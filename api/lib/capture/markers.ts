/**
 * What a person asked capture to ignore (decisions 0033 and 0084): a card or account that is not theirs (a family
 * member's card on the same phone, a work card, a parent's account) named by who sends its messages and its last
 * digits, every message of one sender, or a word or phrase. Each rule is a `capture_markers` row whose value is
 * `<sender>|<digits or phrase>`: the catalog slug, `s:<folded sender id>`, or `*` for any bank. Rules kept before
 * decision 0084 have no `|` and mean any bank.
 *
 * At intake, before anything of a message is kept, a phrase or a whole sender drops it, and digits drop it only when
 * every card or account number it names is an ignored card (`ignoredAtIntake`). After the model reads it, the account
 * its movement belongs to decides (`ignoredCardOf`). So money sent to or received from an ignored card stays the
 * person's.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import { captureMarkers, userWallets } from "../../../db/schema";
import { CAPTURE_WALLET_KINDS, type CaptureWalletKind } from "../../../contracts/capture";
import { lockLedgerOwner } from "../../services/ledger-writer";
import { invalidateFinanceUserCache } from "../../services/finance-semantic-layer";
import { getDb } from "../../queries/connection";
import { asciiDigits } from "../anonymizer";
import { normalizeArabic } from "../unified-normalizer";
import { CAPTURE_CURRENCY_WORDS } from "./intake";
import type { CaptureOwner } from "./devices";
import { sameDigits } from "./wallet-choice";

export const CAPTURE_IGNORE_KINDS = ["ignore_card", "ignore_phrase"] as const;
export type CaptureIgnoreKind = (typeof CAPTURE_IGNORE_KINDS)[number];

/** Ignore rules one person may keep. */
export const CAPTURE_MARKERS_MAX = 30;
/** The longest phrase a rule keeps: with its sender it fits the stored value. */
export const IGNORE_PHRASE_MAX = 60;

/** Words in nearly every bank message: ignoring one would hide everything. Built on first use (intake imports this). */
let tooCommon: Set<string> | null = null;
const TOO_COMMON = () =>
  (tooCommon ??= new Set(
    [...CAPTURE_CURRENCY_WORDS, "تم", "من", "في", "على", "الى", "خصم", "ايداع", "تحويل", "بطاقه", "بطاقتك", "حساب", "حسابك", "card", "account", "bank"].map(
      (word) => fold(word),
    ),
  ));

/** The form phrases are compared in: Arabic letters folded, digits as ASCII, lower case, single spaces. */
function fold(text: string): string {
  return normalizeArabic(asciiDigits(text)).toLowerCase().replace(/\s+/g, " ").trim();
}

/** One rule as the intake and the app read it. */
export interface IgnoreRule {
  id: number;
  kind: CaptureIgnoreKind;
  /** Who sends the messages: a catalog slug or `s:<folded sender id>`; null for any bank. */
  head: string | null;
  /** The last digits (3 or 4), the folded phrase, or "" for every message of `head`. */
  body: string;
  hits: number;
  lastHitAt: Date | null;
}

const HEAD = /^(?:\*|s:[\p{L}\p{N}]{2,40}|[a-z0-9][a-z0-9_.-]{0,63})$/u;

/** A stored row as a rule; null for a row of another kind. */
export function ignoreRuleOf(row: { id: number; kind: string; value: string; hits?: number | null; lastHitAt?: Date | null }): IgnoreRule | null {
  if (!(CAPTURE_IGNORE_KINDS as readonly string[]).includes(row.kind)) return null;
  const bar = row.value.indexOf("|");
  const head = bar > 0 ? row.value.slice(0, bar) : null;
  const scoped = head !== null && HEAD.test(head);
  return {
    id: row.id,
    kind: row.kind as CaptureIgnoreKind,
    head: scoped && head !== "*" ? head : null,
    body: scoped ? row.value.slice(bar + 1) : row.value,
    hits: row.hits ?? 0,
    lastHitAt: row.lastHitAt ?? null,
  };
}

/** The value a rule is stored as. */
export function ignoreRuleValue(head: string | null, body: string): string {
  return `${head ?? "*"}|${body}`;
}

/** A rule's digits or phrase as kept, or why it is refused (an Arabic message for the person). */
export function ignoreRuleBody(kind: CaptureIgnoreKind, raw: string): { body: string } | { error: string } {
  if (kind === "ignore_card") {
    const digits = asciiDigits(raw).replace(/\D/g, "");
    if (digits.length < 3 || digits.length > 4) return { error: "اكتب آخر 3 أو 4 أرقام من الكارت أو الحساب." };
    // As the bank writes them: compared on four when the message has four too, else on the last three.
    return { body: digits };
  }
  const body = fold(raw);
  if (body.length < 3) return { error: "الجملة قصيرة أوي، اكتب 3 حروف على الأقل." };
  if (body.length > IGNORE_PHRASE_MAX) return { error: "الجملة طويلة أوي، اكتب كلمة أو اتنين زي ما هما في الرسالة." };
  if (TOO_COMMON().has(body)) return { error: "الكلمة دي موجودة في كل رسايل البنوك، فهتخفي كل حاجة. اختار حاجة أوضح، زي اسم الكارت." };
  return { body };
}

export interface CaptureIgnoreRules {
  rules: IgnoreRule[];
}

export async function captureIgnoreRulesOf(owner: CaptureOwner, reader: Pick<ReturnType<typeof getDb>, "select"> = getDb()): Promise<CaptureIgnoreRules> {
  const rows = await reader
    .select({ id: captureMarkers.id, kind: captureMarkers.kind, value: captureMarkers.value, hits: captureMarkers.hits, lastHitAt: captureMarkers.lastHitAt })
    .from(captureMarkers)
    .where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), inArray(captureMarkers.kind, [...CAPTURE_IGNORE_KINDS])))
    .orderBy(captureMarkers.id);
  return { rules: rows.flatMap((row) => ignoreRuleOf(row) ?? []) };
}

/** A rule for any bank fits every message; a message whose sender is not known fits every rule. */
const fits = (rule: IgnoreRule, head: string | null) => rule.head === null || head === null || rule.head === head;

/** The ignored card these digits belong to, for a message from `head`. */
export function ignoredCardOf(rules: CaptureIgnoreRules, head: string | null, suffix: string | null | undefined): IgnoreRule | null {
  if (!suffix) return null;
  return rules.rules.find((rule) => rule.kind === "ignore_card" && rule.body !== "" && fits(rule, head) && sameDigits(rule.body, suffix)) ?? null;
}

/**
 * The rule that drops a message at intake, while its text is whole and before anything of it is kept: every message
 * of an ignored sender, a phrase it carries, or card numbers that are all ignored cards. A message that also names a
 * card of the person's (money sent to or received from an ignored card) waits for the model: `ignoredCardOf` then
 * looks at the side the money moved on.
 */
export function ignoredAtIntake(rules: CaptureIgnoreRules, head: string | null, suffixes: readonly string[], text: string): IgnoreRule | null {
  if (rules.rules.length === 0) return null;
  const whole = rules.rules.find((rule) => rule.kind === "ignore_card" && rule.body === "" && head !== null && rule.head === head);
  if (whole) return whole;
  const phrases = rules.rules.filter((rule) => rule.kind === "ignore_phrase" && rule.body !== "" && fits(rule, head));
  if (phrases.length) {
    const folded = fold(text);
    const said = phrases.find((rule) => folded.includes(rule.body));
    if (said) return said;
  }
  if (suffixes.length === 0) return null;
  let first: IgnoreRule | null = null;
  for (const suffix of suffixes) {
    const card = ignoredCardOf(rules, head, suffix);
    if (!card) return null;
    first ??= card;
  }
  return first;
}

/** Counts one message a rule hid; nothing of the message is kept. */
export async function noteIgnoreHit(owner: CaptureOwner, rule: IgnoreRule, at = new Date(), writer: Pick<ReturnType<typeof getDb>, "update"> = getDb()): Promise<void> {
  await writer.update(captureMarkers)
    .set({ hits: sql`${captureMarkers.hits} + 1`, lastHitAt: at })
    .where(and(eq(captureMarkers.id, rule.id), eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType)));
}

/** The rules as the app lists them: the digits or phrase, who sends them, and what each one hid. */
export async function listCaptureMarkers(owner: CaptureOwner) {
  const rows = await getDb()
    .select({ id: captureMarkers.id, kind: captureMarkers.kind, value: captureMarkers.value, createdAt: captureMarkers.createdAt, hits: captureMarkers.hits, lastHitAt: captureMarkers.lastHitAt })
    .from(captureMarkers)
    .where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), inArray(captureMarkers.kind, [...CAPTURE_IGNORE_KINDS])))
    .orderBy(captureMarkers.id);
  return rows.flatMap((row) => {
    const rule = ignoreRuleOf(row);
    if (!rule) return [];
    return [{
      id: rule.id,
      kind: rule.kind,
      // Builds before decision 0084 show this alone.
      value: rule.body,
      sourceSlug: rule.head && !rule.head.startsWith("s:") ? rule.head : null,
      sender: rule.head?.startsWith("s:") ? rule.head.slice(2) : null,
      wholeSender: rule.kind === "ignore_card" && rule.body === "",
      hits: rule.hits,
      lastHitAt: rule.lastHitAt,
      createdAt: row.createdAt,
    }];
  });
}

export async function walletBalanceKind(owner: CaptureOwner, walletId: number, reader: Pick<ReturnType<typeof getDb>, "select"> = getDb()): Promise<CaptureWalletKind> {
  const rows = await reader.select({ value: captureMarkers.value }).from(captureMarkers).where(and(
    eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "wallet_kind"), like(captureMarkers.value, `${walletId}:%`),
  ));
  if (rows.length !== 1) return "unknown";
  const kind = rows[0].value.split(":")[1];
  return CAPTURE_WALLET_KINDS.includes(kind as CaptureWalletKind) ? kind as CaptureWalletKind : "unknown";
}

export async function setWalletBalanceKind(owner: CaptureOwner, walletId: number, kind: CaptureWalletKind): Promise<void> {
  if (!Number.isSafeInteger(walletId) || walletId <= 0 || !CAPTURE_WALLET_KINDS.includes(kind)) throw new TRPCError({ code: "BAD_REQUEST", message: "اختار نوع المحفظة من الاختيارات." });
  await getDb().transaction(async (tx) => {
    await lockLedgerOwner(tx, owner);
    const [wallet] = await tx.select({ id: userWallets.id }).from(userWallets).where(and(eq(userWallets.id, walletId), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType)));
    if (!wallet) throw new TRPCError({ code: "NOT_FOUND", message: "المحفظة مش موجودة في حسابك." });
    await tx.delete(captureMarkers).where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "wallet_kind"), like(captureMarkers.value, `${walletId}:%`)));
    await tx.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind: "wallet_kind", value: `${walletId}:${kind}` });
  });
  await invalidateFinanceUserCache(owner.userId, owner.userType);
}

/** The message for a person who keeps the most rules already. */
export const IGNORE_FULL_MESSAGE = `وصلت لأقصى عدد (${CAPTURE_MARKERS_MAX}). شيل حاجة قديمة الأول.`;

/**
 * Adds one rule: digits or a phrase, of one sender (`head`, checked by the caller) or of any bank. A card's past is
 * not touched here; `ignoreAccount` in `account-removal.ts` asks about it.
 */
export async function addCaptureMarker(owner: CaptureOwner, kind: CaptureIgnoreKind, raw: string, head: string | null = null): Promise<{ id: number; value: string }> {
  const checked = ignoreRuleBody(kind, raw);
  if ("error" in checked) throw new TRPCError({ code: "BAD_REQUEST", message: checked.error });
  const value = ignoreRuleValue(head, checked.body);
  const existing = (await captureIgnoreRulesOf(owner)).rules;
  const same = existing.find((rule) => rule.kind === kind && rule.head === head && rule.body === checked.body);
  if (same) return { id: same.id, value: same.body };
  if (existing.length >= CAPTURE_MARKERS_MAX) throw new TRPCError({ code: "FORBIDDEN", message: IGNORE_FULL_MESSAGE });
  const [inserted] = await getDb().insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind, value });
  return { id: Number((inserted as { insertId?: number }).insertId), value: checked.body };
}

/** Removes one ignore rule; messages it hid until now do not come back (nothing of them was kept). */
export async function removeCaptureMarker(owner: CaptureOwner, id: number): Promise<void> {
  await getDb()
    .delete(captureMarkers)
    .where(and(eq(captureMarkers.id, id), eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType),
      inArray(captureMarkers.kind, [...CAPTURE_IGNORE_KINDS])));
}

/**
 * A word only one wallet's messages carry ("Credit", "Platinum", the wallet's own name), given when the person adds or
 * edits the wallet (decision 0068). Kept as `wallet_mark` `<walletId>:<folded word>`, like `wallet_kind`; a message that
 * carries the marks of exactly one wallet lands on it before the bank and digits are looked at.
 */
export const WALLET_MARK_MAX = 40;

/** The mark as stored, or why it is refused (an Arabic message for the person). */
export function walletMarkValue(raw: string): { value: string } | { error: string } {
  const value = fold(raw);
  if (value.length < 3) return { error: "العلامة قصيرة أوي، اكتب 3 حروف على الأقل." };
  if (value.length > WALLET_MARK_MAX) return { error: "العلامة طويلة أوي، اكتب كلمة أو اتنين بس." };
  if (TOO_COMMON().has(value)) return { error: "الكلمة دي موجودة في كل رسايل البنوك. اختار كلمة بتيجي في رسايل الكارت ده بس." };
  return { value };
}

/** Every wallet's mark, by wallet id. */
export async function walletMarksOf(owner: CaptureOwner, reader: Pick<ReturnType<typeof getDb>, "select"> = getDb()): Promise<Map<number, string>> {
  const rows = await reader.select({ value: captureMarkers.value }).from(captureMarkers)
    .where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "wallet_mark")));
  const marks = new Map<number, string>();
  for (const { value } of rows) {
    const split = value.indexOf(":");
    const id = Number(value.slice(0, split));
    if (split > 0 && Number.isSafeInteger(id) && id > 0) marks.set(id, value.slice(split + 1));
  }
  return marks;
}

/**
 * Replaces a wallet's mark (null or empty removes it), inside the caller's transaction. The caller has checked the
 * wallet is the person's. Throws a BAD_REQUEST the person can read when the word cannot tell messages apart.
 */
export async function setWalletMark(tx: Pick<ReturnType<typeof getDb>, "delete" | "insert">, owner: CaptureOwner, walletId: number, raw: string | null): Promise<void> {
  const checked = raw?.trim() ? walletMarkValue(raw) : null;
  if (checked && "error" in checked) throw new TRPCError({ code: "BAD_REQUEST", message: checked.error });
  await tx.delete(captureMarkers).where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "wallet_mark"), like(captureMarkers.value, `${walletId}:%`)));
  if (checked) await tx.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind: "wallet_mark", value: `${walletId}:${checked.value}` });
}

/**
 * The one wallet whose mark the message carries; none, or two, give null (the bank and digits decide then). When two
 * marks are found, the one wallet among them of the message's own sender (`ofSender`) still wins.
 */
export function markedWallet(marks: Map<number, string>, text: string, ofSender: ReadonlySet<number> = new Set()): number | null {
  if (marks.size === 0) return null;
  const folded = fold(text);
  const found = [...marks].filter(([, mark]) => folded.includes(mark)).map(([id]) => id);
  if (found.length === 1) return found[0];
  const mine = found.filter((id) => ofSender.has(id));
  return mine.length === 1 ? mine[0] : null;
}
