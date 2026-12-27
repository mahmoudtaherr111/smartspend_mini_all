/**
 * What the engine knows about the user for one reading, and the views of it that the prompt,
 * the guard and the policy each take.
 *
 * Everything here is pure: no database, no environment, no clock. `context.ts` loads the rows
 * and hands them to `assembleContext`; an evaluation script with no MySQL builds the same
 * context from its own fixtures. The engine imports only this file, so importing the engine
 * never opens a connection.
 *
 * The bounds are the scale contract (SPEC section 9): a reading's context never grows with a
 * user's history, whatever the user has stored.
 */
import { TAXONOMY_VERSION, taxonomySub } from "../../../contracts/taxonomy";
import { isUnambiguousFiling, v2OfStored } from "./bridge";
import type { GuardContext } from "./guard";
import { foldForMatch } from "./numbers";
import type { PolicyFacts } from "./policy";
import type { PromptCommitment, PromptContext, PromptPerson, PromptVocabulary, PromptWallet } from "./prompt";
import { foldName, personNameKey, sameName } from "../names/name-key";

export const CONTEXT_LIMITS = {
  people: 30,
  commitments: 25,
  wallets: 10,
  vocabulary: 30,
  businessCategories: 40,
  /** How many of the latest ledger rows the "familiar" rule looks at. */
  familiarRows: 400,
  /** Saves of a pair, within those rows, that make it familiar. */
  familiarSaves: 2,
} as const;

/** A commitment as offered to the model, with what the reference stands for kept beside it. */
export interface ContextCommitment extends PromptCommitment {
  cashflowId: number;
}

export interface ResolvedCommitment {
  cashflowId: number;
  /** The open due date a payment of it would settle, when one is open. */
  dueDay: string | null;
}

export interface ReadingContext {
  /** Cairo business day `YYYY-MM-DD` and its weekday in English. */
  today: string;
  weekday: string;
  people: PromptPerson[];
  commitments: ContextCommitment[];
  /** `c1` → the commitment it names. Only references in here can reach a saved row. */
  commitmentRefs: ReadonlyMap<string, ResolvedCommitment>;
  wallets: PromptWallet[];
  /** `w1` → `user_wallets.id`. */
  walletRefs: ReadonlyMap<string, number>;
  vocabulary: PromptVocabulary[];
  /** Has the user saved this v2 category and subcategory (as its stored pair) at least twice lately? */
  isFamiliar: (category: string, sub: string) => boolean;
  /** Is this name, as said, one of the user's own people? */
  isKnownPerson: (name: string) => boolean;
  /** Could this name be one of the user's people written in the other script («a7med» for «أحمد»)? */
  resemblesKnownPerson: (name: string) => boolean;
  businessMode: boolean;
  /** The active business's own category names; empty outside business mode. */
  businessCategories: string[];
  /** Parts that failed to load and were left empty, for the trace. Never content. */
  degraded: string[];
}

// ─── The rows each part is built from ────────────────────────────────────────────

export interface ContactRow {
  name: string;
  relation?: string | null;
  aliases?: unknown;
  isSilenced?: boolean | null;
}

export interface CommitmentInput {
  cashflowId: number;
  title: string;
  kindLabel: string;
  /** What is due next, when known. */
  amount: number | null;
  /** The day it is due as the user sees it (after a move), or null when no date is open. */
  dueDay: string | null;
  /** The due date's own key, which a settlement is recorded under; defaults to `dueDay`. */
  settleDay?: string | null;
  person: string | null;
}

export interface WalletRow {
  id: number;
  name: string;
}

export interface VocabularyRow {
  purpose?: { category: string; sub: string; version: string } | null;
  phrase: string;
  /** As stored today: `contracts/categories.ts` names. */
  category: string;
  subCategory: string | null;
  /** Newest first is decided by this, across both sources. */
  at: number;
}

export interface FilingRow {
  category: string;
  subCategory: string | null;
  /** The reading's own pair, stored beside the legacy names since taxonomy 2 (absent on older rows). */
  purpose?: { category: string | null; sub: string | null; version: string | null } | null;
}

export interface FamiliarPurposeRow {
  category: string;
  sub: string;
  count: number;
}

export interface ContextParts {
  today: string;
  weekday: string;
  businessMode?: boolean;
  /** Most used first. */
  contacts?: ContactRow[];
  /** In any order: references are assigned here, earliest due first. */
  commitments?: CommitmentInput[];
  /** In the order the wallet screen shows them. */
  wallets?: WalletRow[];
  vocabulary?: VocabularyRow[];
  /** The user's latest ledger rows, newest first. */
  recentFilings?: FilingRow[];
  /** Compact per-owner counts maintained by the ledger writer (`user_purpose_counts`). */
  familiarPurposeCounts?: readonly FamiliarPurposeRow[];
  businessCategories?: string[];
  degraded?: string[];
}

// ─── People ──────────────────────────────────────────────────────────────────────

/** A stripped form shorter than this is too likely to be another word. */
const MIN_STRIPPED = 3;

/** Arabic attaches «و», «ل», «لل» and «ال» to the word they belong to: «لأحمد» is «أحمد». */
function wordForms(word: string): string[] {
  const forms = new Set([word]);
  const bases = word.startsWith("و") && word.length - 1 >= MIN_STRIPPED ? [word, word.slice(1)] : [word];
  for (const base of bases) {
    forms.add(base);
    for (const prefix of ["لل", "ال", "ل"]) {
      if (base.startsWith(prefix) && base.length - prefix.length >= MIN_STRIPPED) {
        forms.add(base.slice(prefix.length));
        break;
      }
    }
  }
  return [...forms];
}

/** Kunya, title and theophoric lead words that cannot identify a multi-word contact on their own. */
const NON_STANDALONE_FIRST_WORDS = new Set([
  "ام", "ابو", "عبد", "الشيخ", "شيخ", "الحاج", "حاج", "دكتور", "الدكتور",
]);

/** A name as the keys it may be matched by: the whole name and its first word, each with or without a prefix. */
function nameKeys(raw: string, includeFirst: boolean): string[] {
  const folded = foldForMatch(raw);
  if (folded.length < 2) return [];
  const [first, ...rest] = folded.split(" ");
  const allowFirst =
    includeFirst &&
    rest.length > 0 &&
    !NON_STANDALONE_FIRST_WORDS.has(first);
  const keys = new Set<string>([folded]);
  for (const form of wordForms(first)) {
    keys.add([form, ...rest].join(" "));
    if (allowFirst && form.length >= 2 && !NON_STANDALONE_FIRST_WORDS.has(form)) {
      keys.add(form);
    }
  }
  return [...keys];
}

function aliasesOf(value: unknown): string[] {
  const list = typeof value === "string" ? safeJson(value) : value;
  return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/** Resolve only unambiguous names. Full names must agree in full; a first name or alias
 * can identify one contact but cannot choose between two people. */
export function personResolver<T extends ContactRow>(contacts: readonly T[]): (name: string) => T | undefined {
  const index = new Map<string, Set<T>>();
  for (const contact of contacts) {
    for (const raw of [contact.name, ...aliasesOf(contact.aliases)]) {
      for (const key of nameKeys(raw, true)) {
        const owners = index.get(key) ?? new Set<T>();
        owners.add(contact);
        index.set(key, owners);
      }
    }
  }
  return (name) => {
    const matches = new Set(nameKeys(name, false).flatMap(key => [...(index.get(key) ?? [])]));
    return matches.size === 1 ? matches.values().next().value : undefined;
  };
}

/**
 * True when a name not known as written sounds like one of the user's people written in the other script: «a7med» or
 * "ahmed" beside a saved «أحمد», or «أحمد» beside a saved "Ahmed". Saving it would add the same person twice, and its
 * sounds alone cannot choose the person («حامد» sounds like "ahmed" too), so such an entry is shown first. Keys equal
 * at any length: a false alarm costs one question, a missed one a duplicate person.
 */
export function personLookalike(contacts: readonly ContactRow[]): (name: string) => boolean {
  const latin = (text: string) => /[a-z]/i.test(text);
  const keyOf = (text: string) => foldName(text).split(" ").filter(Boolean).map(personNameKey).join(" ");
  const known = contacts
    .filter((contact) => !contact.isSilenced)
    .flatMap((contact) => [contact.name, ...aliasesOf(contact.aliases)])
    .filter((raw): raw is string => typeof raw === "string" && raw.trim().length > 0)
    .map((raw) => ({ latin: latin(raw), keys: new Set([keyOf(raw), personNameKey(foldName(raw).split(" ")[0] ?? "")].filter(Boolean)) }));
  return (name) => {
    const key = keyOf(name);
    if (!key.trim()) return false;
    const written = latin(name);
    return known.some((entry) => entry.latin !== written && entry.keys.has(key));
  };
}

export function personMatcher(contacts: readonly ContactRow[]): (name: string) => boolean {
  const resolve = personResolver(contacts);
  return name => resolve(name) !== undefined;
}

// ─── Ledger familiarity ──────────────────────────────────────────────────────────

const pairKey = (category: string, sub: string) => `${category}/${sub}`;

/**
 * The taxonomy pair a ledger row was saved as: its stored purpose when it has one, else the one pair its legacy names
 * stand for. Legacy names several pairs share prove nothing: salary's base, pension and other are all «مرتب / مرتب
 * أساسي», and a salary saved by name only was never familiar, so every salary of 5,000 or more was shown first.
 */
export function resolveStoredPurposePair(row: FilingRow): { category: string; sub: string } | null {
  const purpose = row.purpose;
  if (purpose?.category && purpose.sub && purpose.version === TAXONOMY_VERSION && taxonomySub(purpose.category, purpose.sub)) {
    return { category: purpose.category, sub: purpose.sub };
  }
  if (!isUnambiguousFiling({ category: row.category, subCategory: row.subCategory || "عام" })) return null;
  const v2 = v2OfStored(row.category, row.subCategory);
  return v2 ? { category: v2.category, sub: v2.sub } : null;
}

function filedPair(row: FilingRow): string | undefined {
  const resolved = resolveStoredPurposePair(row);
  return resolved ? pairKey(resolved.category, resolved.sub) : undefined;
}

/** The taxonomy pairs saved at least `CONTEXT_LIMITS.familiarSaves` times in the given rows. */
export function familiarPairs(rows: readonly FilingRow[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const row of rows.slice(0, CONTEXT_LIMITS.familiarRows)) {
    const key = filedPair(row);
    if (key) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Set([...counts].filter(([, count]) => count >= CONTEXT_LIMITS.familiarSaves).map(([key]) => key));
}

/** The taxonomy pairs whose maintained save counts reach `CONTEXT_LIMITS.familiarSaves`. */
export function familiarPairsFromCounts(rows: readonly FamiliarPurposeRow[]): ReadonlySet<string> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!taxonomySub(row.category, row.sub)) continue;
    const key = pairKey(row.category, row.sub);
    counts.set(key, (counts.get(key) ?? 0) + Math.max(0, Number(row.count) || 0));
  }
  return new Set([...counts].filter(([, count]) => count >= CONTEXT_LIMITS.familiarSaves).map(([key]) => key));
}

// ─── Assembly ────────────────────────────────────────────────────────────────────

/** Earliest due first, then the commitment's id: the same commitments always get the same references. */
function byDueThenId(a: CommitmentInput, b: CommitmentInput): number {
  if (a.dueDay && b.dueDay && a.dueDay !== b.dueDay) return a.dueDay < b.dueDay ? -1 : 1;
  if (a.dueDay && !b.dueDay) return -1;
  if (!a.dueDay && b.dueDay) return 1;
  return a.cashflowId - b.cashflowId;
}

function vocabularyOf(rows: readonly VocabularyRow[]): PromptVocabulary[] {
  const seen = new Set<string>();
  const out: PromptVocabulary[] = [];
  for (const row of [...rows].sort((a, b) => b.at - a.at)) {
    const phrase = String(row.phrase ?? "").trim();
    const folded = foldForMatch(phrase);
    if (!folded || seen.has(folded)) continue;
    const v2 = row.purpose?.version === TAXONOMY_VERSION && taxonomySub(row.purpose.category, row.purpose.sub)
      ? row.purpose : v2OfStored(row.category, row.subCategory);
    if (!v2) continue;
    seen.add(folded);
    out.push({ phrase, category: v2.category, sub: v2.sub });
    if (out.length >= CONTEXT_LIMITS.vocabulary) break;
  }
  return out;
}

export function assembleContext(parts: ContextParts): ReadingContext {
  const contacts = parts.contacts ?? [];
  const people = contacts
    .filter((contact) => !contact.isSilenced && String(contact.name ?? "").trim())
    .slice(0, CONTEXT_LIMITS.people)
    .map((contact): PromptPerson => (contact.relation?.trim()
      ? { name: contact.name.trim(), relation: contact.relation.trim() }
      : { name: contact.name.trim() }));

  const commitmentRefs = new Map<string, ResolvedCommitment>();
  const commitments = [...(parts.commitments ?? [])]
    .sort(byDueThenId)
    .slice(0, CONTEXT_LIMITS.commitments)
    .map((item, index): ContextCommitment => {
      const ref = `c${index + 1}`;
      commitmentRefs.set(ref, { cashflowId: item.cashflowId, dueDay: item.settleDay ?? item.dueDay });
      return {
        ref,
        cashflowId: item.cashflowId,
        title: item.title,
        kindLabel: item.kindLabel,
        amount: item.amount,
        dueDay: item.dueDay,
        person: item.person,
      };
    });

  const walletRefs = new Map<string, number>();
  const wallets = (parts.wallets ?? [])
    .filter((wallet) => String(wallet.name ?? "").trim())
    .slice(0, CONTEXT_LIMITS.wallets)
    .map((wallet, index): PromptWallet => {
      const ref = `w${index + 1}`;
      walletRefs.set(ref, wallet.id);
      return { ref, name: wallet.name.trim() };
    });

  const familiar = parts.familiarPurposeCounts !== undefined
    ? familiarPairsFromCounts(parts.familiarPurposeCounts)
    : familiarPairs(parts.recentFilings ?? []);
  const businessMode = Boolean(parts.businessMode);
  const businessCategories = businessMode
    ? [...new Set((parts.businessCategories ?? []).map((name) => String(name ?? "").trim()).filter(Boolean))].slice(0, CONTEXT_LIMITS.businessCategories)
    : [];

  return {
    today: parts.today,
    weekday: parts.weekday,
    people,
    commitments,
    commitmentRefs,
    wallets,
    walletRefs,
    vocabulary: vocabularyOf(parts.vocabulary ?? []),
    isFamiliar: (category, sub) => familiar.has(pairKey(category, sub)),
    isKnownPerson: personMatcher(contacts),
    resemblesKnownPerson: personLookalike(contacts),
    businessMode,
    businessCategories,
    degraded: [...(parts.degraded ?? [])],
  };
}

// ─── Views ───────────────────────────────────────────────────────────────────────

/** A word of `text` is the same name as a meaningful word of `phrase` (three letters or more), in any spelling. */
function mentions(phrase: string, words: string[]): boolean {
  return foldName(phrase).split(" ").some((part) => part.length >= 3 && words.some((word) => sameName(part, word)));
}

/**
 * The prompt's context for one sentence. With `focus` (the setting `understanding_context_focus`, decision 0065), only
 * the commitments and taught words the sentence mentions are sent, by name in any spelling or by the commitment's kind
 * word («قسط», «إيجار»), instead of all of them: the code links payments to commitments by name on its own
 * (`decideMatch`), so a commitment the sentence does not mention gives the model nothing but tokens to pay for.
 */
export function toPromptContext(ctx: ReadingContext, focus?: { sentence: string }): PromptContext {
  const said = focus ? foldName(focus.sentence).split(" ").filter(Boolean) : [];
  // A word with «و» «ب» «ل» «ف» fused in front is read both ways: «لفريده», «والايجار».
  const words = [...said, ...said.filter((word) => word.length >= 4 && /^[وبلف]/u.test(word)).map((word) => word.slice(1))];
  const commitments = focus
    ? ctx.commitments.filter((item) => mentions(item.title, words) || (item.person ? mentions(item.person, words) : false) || mentions(item.kindLabel, words))
    : ctx.commitments;
  const vocabulary = focus ? ctx.vocabulary.filter((entry) => mentions(entry.phrase, words)) : ctx.vocabulary;
  return {
    today: ctx.today,
    weekday: ctx.weekday,
    people: ctx.people,
    // The model sees references only; the ids stay on the server.
    commitments: commitments.map((item) => ({
      ref: item.ref, title: item.title, kindLabel: item.kindLabel, amount: item.amount, dueDay: item.dueDay, person: item.person,
    })),
    wallets: ctx.wallets,
    vocabulary,
    businessCategories: ctx.businessMode ? ctx.businessCategories : [],
  };
}

export const DEFAULT_MAX_AMOUNT = 10_000_000;
export const DEFAULT_MAX_DAYS_BACK = 366;

/** A positive number from a setting, or the fallback when it is missing or not one. */
export function numberSetting(settings: Record<string, string> | undefined, name: string, fallback: number): number {
  const value = Number(settings?.[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function toGuardContext(ctx: ReadingContext, settings: Record<string, string> = {}): GuardContext {
  return {
    commitmentRefs: new Set(ctx.commitmentRefs.keys()),
    walletRefs: new Set(ctx.walletRefs.keys()),
    today: ctx.today,
    maxAmount: numberSetting(settings, "understanding_max_amount", DEFAULT_MAX_AMOUNT),
    maxDaysBack: Math.floor(numberSetting(settings, "understanding_max_days_back", DEFAULT_MAX_DAYS_BACK)),
  };
}

export function toPolicyFacts(ctx: ReadingContext): PolicyFacts {
  return { isFamiliar: ctx.isFamiliar, isKnownPerson: ctx.isKnownPerson, resemblesKnownPerson: ctx.resemblesKnownPerson };
}
