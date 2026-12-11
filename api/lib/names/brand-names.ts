/**
 * Which catalog entry (a subscription, an installment company, a phone line…) a few words name, however they are said
 * (docs/decisions/0074-one-brand-resolver.md). The voice call, the AI Center, the commitment form and the matcher all
 * ask this one place, so «شات جي بي تي», «تشات جي بي تي», "chat gpt", "ChatGPT", «جي بي تي» and "GPT" are the same
 * ChatGPT everywhere.
 *
 * It builds on the consonant key of decision 0065 (`nameKey`): a name is compared as the key of its words written
 * together, so a name said in pieces («شات جي بي تي», "chat gpt") meets the name written as one word ("ChatGPT"). A run
 * of the text's words (up to five) is compared with each name of each entry: its English and Arabic names, the aliases
 * the admin keeps, and the plain-word statement tokens. Equal keys match; one edit apart matches only on keys of five
 * sounds or more; keys under three sounds match only the very same word. A longer run wins over a shorter one, so
 * «يوتيوب ميوزك» is YouTube Music, not YouTube Premium; two entries that tie are no answer, never a guess.
 *
 * No model and no I/O: a few string operations per word, cheap enough for every sentence and every row of a period.
 */
import { levenshtein } from "../fuzzy-match";
import { foldName, nameKey, ordinaryWord } from "./name-key";

/** One catalog entry as the resolver needs it (`CatalogSubscription` and the seed both fit). */
export interface BrandEntry {
  slug: string;
  kind: string;
  name: string;
  nameAr: string;
  /** Other names the admin added: spelled-out letters («جي بي تي»), a product («كلود كود»), a short form ("GPT"). */
  aliases?: readonly string[] | null;
  /** Card-statement tokens; only the plain-word ones ("openai", "anthropic") count as names. */
  matchTokens?: readonly string[] | null;
  status?: string;
}

interface Form {
  slug: string;
  /** Every key this name may have (see `nameKeys`). */
  keys: string[];
  /** The name's words, folded and joined: how a short key is compared. */
  folded: string;
  /** How many sounds the name has: the run that matches more of a name wins. */
  size: number;
}

export interface BrandIndex {
  forms: Form[];
  /** Exact lookups by key. */
  byKey: Map<string, Form[]>;
  /** Names by key length, for the one-edit look (a typo changes the length by one at most). */
  byLength: Map<number, Form[]>;
  /** Names of one or two sounds by their folded spelling: they match only the very same word. */
  byFolded: Map<string, Form[]>;
  entries: Map<string, BrandEntry>;
}

export interface BrandMatch {
  slug: string;
  entry: BrandEntry;
  /** The text's words that named it. */
  said: string;
  /** Equal keys (true) or one edit apart (false). */
  exact: boolean;
  /** Every word of the text besides `said` is a generic word («اشتراك», «قسط»…): the text is only the name. */
  whole: boolean;
}

export interface FindOptions {
  /** Only entries of these kinds (`subscription_catalog.kind`). Default: every kind but "store". */
  kinds?: ReadonlySet<string> | readonly string[];
  /**
   * The text is known to name a service (a commitment's title, a question about one): a name that is also an everyday
   * word («شاهد», «كريم», «طلبات») may then stand alone. Without a cue such a word needs «اشتراك» or a like word beside it.
   */
  cued?: boolean;
}

/** The longest run of words compared with a name: «جي بي تي» is three, «تشات جي بي تي» four. */
const MAX_RUN = 5;
/** Shortest key a one-edit typo may be forgiven on (decision 0065). */
const TYPO_FROM = 5;

/**
 * Words that say what kind of payment it is, never which one: they may stand around a name without changing it, and
 * a text made of a name and these words is the name alone (`whole`).
 */
export const GENERIC_NAME_WORDS = new Set([
  "اشتراك", "اشتراكات", "اشترك", "اشتركت", "باقه", "باقة", "خطه", "خطة", "قسط", "اقساط", "تقسيط", "فاتوره", "فاتورة", "حساب",
  "شهري", "شهريه", "سنوي", "سنويه", "خدمه", "خدمة", "تطبيق", "ابلكيشن", "برنامج", "موقع", "التزام", "مصاريف", "دفع", "سداد",
  "subscription", "subscriptions", "subscr", "sub", "plan", "monthly", "yearly", "annual", "app", "membership", "bill",
  // A statement's country or company words ("vodafone egypt", "contact credit") are not the name.
  "egypt", "eg", "com", "credit",
].map((word) => foldName(word)));

/** Words that name a service only next to a cue (decision 0065's `SUBSCRIPTION_CUES`), plus the generic ones. */
const CUES = new Set([
  ...GENERIC_NAME_WORDS,
  ...["جددت", "تجديد", "اتجدد", "اتجددت", "اتدفع", "اتدفعت", "اتخصم", "اتخصمت", "دفعت", "سددت", "جدد", "اجدد"].map((word) => foldName(word)),
]);

const ARABIC_LETTER = /[؀-ۿ]/;

/**
 * Catalog names that are also everyday Egyptian words, beyond decision 0065's (`ordinaryWord`): «حالا» is "right now",
 * «أمان» "safety", «فرصة» "a chance", «بسهولة» "easily". Alone, they name the company only beside a cue.
 */
const EVERYDAY_WORDS = new Set(["حالا", "امان", "فرصه", "سهوله", "اتصالات", "وي", "ابجد", "تود"].map((word) => foldName(word)));
const everyday = (word: string) => ordinaryWord(word) || EVERYDAY_WORDS.has(word);

/** A statement token that is plain words ("openai", "amazon prime"), not a descriptor pattern ("google *", "apple.com/bill"). */
function plainToken(token: string): boolean {
  const folded = foldName(token);
  return /^[a-z0-9 +']+$/i.test(token.trim()) && folded.length >= 3;
}

/**
 * The keys of a run of folded words. Words of one script are keyed together, so a name said in pieces meets the same
 * name written as one word; a run that mixes scripts is keyed word by word and the keys joined. Arabic words ending in
 * «ه» (a «ة» folded, or typed so) also give the key without it, since the Latin spelling has no letter for it:
 * «سهوله» and "Souhoola" are both `shl`. The phone's search uses the same rule
 * (`mobile/app/lib/src/features/commitments/brand_search.dart`); both are held to `mobile/app/test/fixtures/name_keys.json`.
 */
export function nameKeys(words: readonly string[]): string[] {
  if (!words.length) return [];
  const arabic = words.map((word) => ARABIC_LETTER.test(word));
  const oneScript = arabic.every(Boolean) || arabic.every((value) => !value);
  const key = (list: readonly string[]) => (oneScript ? nameKey(list.join("")) : list.map((word) => nameKey(word)).join(""));
  const keys = new Set([key(words)]);
  const bare = words.map((word) => (ARABIC_LETTER.test(word) && word.length >= 3 ? word.replace(/ه$/u, "") : word));
  if (bare.some((word, index) => word !== words[index])) keys.add(key(bare));
  keys.delete("");
  return [...keys];
}

function formOf(slug: string, label: string): Form | null {
  const words = foldName(label).split(" ").filter((word) => word && !GENERIC_NAME_WORDS.has(word));
  const keys = nameKeys(words);
  if (!keys.length) return null;
  return { slug, keys, folded: words.join(""), size: Math.max(...keys.map((key) => key.length)) };
}

/** The index of the active entries: build it once per catalog load and reuse it for every text. */
export function buildBrandIndex(entries: readonly BrandEntry[]): BrandIndex {
  const forms: Form[] = [];
  const byKey = new Map<string, Form[]>();
  const byLength = new Map<number, Form[]>();
  const byFolded = new Map<string, Form[]>();
  const kept = new Map<string, BrandEntry>();
  for (const entry of entries) {
    if (entry.status && entry.status !== "active") continue;
    kept.set(entry.slug, entry);
    const labels = [entry.name, entry.nameAr, ...(entry.aliases ?? []), ...(entry.matchTokens ?? []).filter(plainToken)];
    const seen = new Set<string>();
    for (const label of labels) {
      const form = formOf(entry.slug, label);
      if (!form || seen.has(form.keys.join("|") + form.folded)) continue;
      seen.add(form.keys.join("|") + form.folded);
      forms.push(form);
      for (const key of form.keys) byKey.set(key, [...(byKey.get(key) ?? []), form]);
      for (const length of new Set(form.keys.map((key) => key.length))) byLength.set(length, [...(byLength.get(length) ?? []), form]);
      if (form.keys.some((key) => key.length < 3)) byFolded.set(form.folded, [...(byFolded.get(form.folded) ?? []), form]);
    }
  }
  return { forms, byKey, byLength, byFolded, entries: kept };
}

/** A text word read without a fused «و» «ب» «ل» «ف» or «ال» in front, when a real word stays: «لنتفليكس», «الشات». */
function bareReadings(word: string): string[] {
  const out = [word];
  if (word.length >= 4 && /^[وبلف]/u.test(word)) out.push(word.slice(1));
  for (const reading of [...out]) {
    const stripped = reading.replace(/^ال(?=\p{L}{3,})/u, "");
    if (stripped !== reading) out.push(stripped);
  }
  return out;
}

interface Hit {
  form: Form;
  exact: boolean;
  start: number;
  end: number;
  /** The run as written, folded: two names with one key («كلود» Claude, «آي كلاود» iCloud) are told apart by it. */
  spelled: string;
}

const scriptOf = (text: string) => (ARABIC_LETTER.test(text) ? "ar" : "latin");

/** Does a run with these keys and folded spelling match this name? */
function matches(form: Form, runKeys: readonly string[], runFolded: string): boolean | "typo" {
  for (const runKey of runKeys) {
    for (const key of form.keys) {
      if (key.length < 3 || runKey.length < 3) {
        // A key of one or two sounds ("WE", «وي», "OSN") is only the very same word.
        if (runFolded === form.folded) return true;
        continue;
      }
      if (runKey === key) return true;
    }
  }
  for (const runKey of runKeys) {
    for (const key of form.keys) {
      if (Math.min(key.length, runKey.length) >= TYPO_FROM && Math.abs(key.length - runKey.length) <= 1 && levenshtein(key, runKey) <= 1) {
        return "typo";
      }
    }
  }
  return false;
}

/**
 * The one entry `text` names, or null when it names none or two entries equally. The run that covers more of a name
 * wins (an exact one over a typo); among runs of one size, the longer run of words; a tie between two entries is no
 * answer.
 */
export function findBrand(index: BrandIndex, text: string, options: FindOptions = {}): BrandMatch | null {
  const kinds = options.kinds ? new Set(options.kinds) : null;
  const allowed = (slug: string) => {
    const entry = index.entries.get(slug);
    if (!entry) return false;
    return kinds ? kinds.has(entry.kind) : entry.kind !== "store";
  };
  const words = foldName(text).split(" ").filter(Boolean);
  if (!words.length) return null;
  const cued = options.cued || words.some((word) => CUES.has(word));
  const hits: Hit[] = [];
  for (let start = 0; start < words.length; start += 1) {
    for (let end = start + 1; end <= Math.min(words.length, start + MAX_RUN); end += 1) {
      const run = words.slice(start, end);
      if (run.every((word) => GENERIC_NAME_WORDS.has(word))) continue;
      // Only the first word may carry a fused prefix: «لشات جي بي تي».
      for (const first of bareReadings(run[0])) {
        const reading = [first, ...run.slice(1)];
        // A word that is also an everyday Arabic word («شاهد») names a service only beside a cue.
        if (reading.length === 1 && everyday(reading[0]) && !cued) continue;
        const runKeys = nameKeys(reading);
        if (!runKeys.length) continue;
        const runFolded = reading.join("");
        const candidates = new Set<Form>();
        for (const key of runKeys) for (const form of index.byKey.get(key) ?? []) candidates.add(form);
        for (const form of index.byFolded.get(runFolded) ?? []) candidates.add(form);
        for (const key of runKeys) {
          if (key.length < TYPO_FROM - 1) continue;
          for (const length of [key.length - 1, key.length, key.length + 1]) for (const form of index.byLength.get(length) ?? []) candidates.add(form);
        }
        for (const form of candidates) {
          if (!allowed(form.slug)) continue;
          const result = matches(form, runKeys, runFolded);
          if (result) hits.push({ form, exact: result === true, start, end, spelled: runFolded });
        }
      }
    }
  }
  if (!hits.length) return null;
  const rank = (hit: Hit) => [hit.form.size, hit.exact ? 1 : 0, hit.end - hit.start] as const;
  hits.sort((a, b) => {
    const [sa, ea, la] = rank(a);
    const [sb, eb, lb] = rank(b);
    return sb - sa || eb - ea || lb - la;
  });
  let [best] = hits;
  const [bestSize, bestExact, bestLength] = rank(best);
  const top = hits.filter((hit) => {
    const [size, exact, length] = rank(hit);
    return size === bestSize && exact === bestExact && length === bestLength;
  });
  if (new Set(top.map((hit) => hit.form.slug)).size > 1) {
    // One key, two entries: the one spelled nearer to what was said, in the same script, when it is clearly nearer
    // («كلاود» is Claude's «كلود», not iCloud's «آي كلاود»). Otherwise no answer.
    const distance = (hit: Hit) => {
      const same = index.forms.filter((form) => form.slug === hit.form.slug && scriptOf(form.folded) === scriptOf(hit.spelled));
      return same.length ? Math.min(...same.map((form) => levenshtein(form.folded, hit.spelled))) : Number.POSITIVE_INFINITY;
    };
    const bySlug = new Map<string, { hit: Hit; distance: number }>();
    for (const hit of top) {
      const d = distance(hit);
      const seen = bySlug.get(hit.form.slug);
      if (!seen || d < seen.distance) bySlug.set(hit.form.slug, { hit, distance: d });
    }
    const ordered = [...bySlug.values()].sort((a, b) => a.distance - b.distance);
    if (!Number.isFinite(ordered[0].distance) || ordered[0].distance === ordered[1].distance) return null;
    best = ordered[0].hit;
  }
  const entry = index.entries.get(best.form.slug)!;
  const rest = [...words.slice(0, best.start), ...words.slice(best.end)];
  return {
    slug: entry.slug,
    entry,
    said: words.slice(best.start, best.end).join(" "),
    exact: best.exact,
    whole: rest.every((word) => GENERIC_NAME_WORDS.has(word) || CUES.has(word)),
  };
}

/** Does `text` name this one entry (its own names, aliases and plain tokens)? For callers that already know the entry. */
export function namesBrand(entry: BrandEntry, text: string, options: Omit<FindOptions, "kinds"> = {}): boolean {
  return findBrand(buildBrandIndex([{ ...entry, status: "active" }]), text, { ...options, kinds: [entry.kind] })?.slug === entry.slug;
}
