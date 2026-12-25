/**
 * What a typed search matches in the ledger. Every word must be found somewhere on the entry or its linked fee: in the
 * words it was recorded with, its category (under its Arabic or English name), the person or wallet on it, or, for a
 * number, its amount. Arabic letters people write in several ways are read as one, in the query and in the row alike.
 */
import { and, eq, inArray, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { englishCategoryNames } from "../../contracts/category-names";
import { TAXONOMY } from "../../contracts/taxonomy";

/** Past this many words the rest are left out, so one request stays bounded. */
const MAX_WORDS = 6;

/** The letters written in place of one another, each replaced by the first of its family. */
const LETTERS: ReadonlyArray<readonly [string, string]> = [
  ["أ", "ا"], ["إ", "ا"], ["آ", "ا"], ["ٱ", "ا"], ["ى", "ي"], ["ئ", "ي"], ["ة", "ه"], ["ؤ", "و"],
];
/** Harakat and the tatweel, which change nothing about the word. */
const MARKS = ["ـ", "ً", "ٌ", "ٍ", "َ", "ُ", "ِ", "ّ", "ْ"];

/** A text as search compares it. */
export function foldSearchText(text: string): string {
  let folded = text.toLowerCase();
  for (const mark of MARKS) folded = folded.replaceAll(mark, "");
  for (const [from, to] of LETTERS) folded = folded.replaceAll(from, to);
  return folded
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/(\d)[,٬](?=\d{3})/g, "$1")
    .replace(/٫/g, ".")
    .replace(/\s+/g, " ")
    .trim();
}

/** A currency written beside an amount says nothing about which entry it is. */
const CURRENCY = "(?:جنيها|جنيه|ج\\.?م\\.?|ج|egp|le|pounds?)";
const CURRENCY_AFTER = new RegExp(`(\\d)\\s*${CURRENCY}(?=\\s|$)`, "g");
const CURRENCY_BEFORE = /(^|\s)(?:egp|le)\s*(?=\d)/g;

export function searchWords(query: string): string[] {
  const text = foldSearchText(query).replace(CURRENCY_AFTER, "$1").replace(CURRENCY_BEFORE, "$1");
  return [...new Set(text.split(" ").filter(Boolean))].slice(0, MAX_WORDS);
}

/** The same folding in SQL, over the given columns joined into one text. */
function foldedColumns(columns: readonly unknown[]): SQL {
  let text: SQL = sql`CONCAT_WS(' ', ${sql.join(columns.map((column) => sql`${column}`), sql`, `)})`;
  for (const mark of MARKS) text = sql`REPLACE(${text}, ${mark}, '')`;
  for (const [from, to] of LETTERS) text = sql`REPLACE(${text}, ${from}, ${to})`;
  return text;
}

/**
 * The ways a searched number may be written in an entry's own words: in Latin or Arabic digits, with or without the
 * thousands comma. Any other word is only itself.
 */
export function writtenForms(word: string): string[] {
  const number = /^(\d+)(\.\d+)?$/.exec(word);
  if (!number) return [word];
  const [, whole, fraction = ""] = number;
  const grouped = (separator: string) => whole.replace(/\B(?=(\d{3})+$)/g, separator) + fraction;
  const arabic = (text: string) => text.replace(/\d/g, (digit) => String.fromCharCode(0x0660 + Number(digit)));
  return [...new Set([word, grouped(","), arabic(word), arabic(grouped(",")), arabic(grouped("٬"))])];
}

const likeText = (word: string) => `%${word.replace(/[\\%_]/g, "\\$&")}%`;

/** The categories a text names, in either language: taxonomy purposes and the names entries are stored under. */
export function categoriesNamed(text: string) {
  const has = (name: string) => foldSearchText(name).includes(text);
  const purposes: string[] = [];
  const subs: Array<{ category: string; sub: string }> = [];
  for (const category of TAXONOMY) {
    if (has(category.nameAr) || has(category.nameEn)) purposes.push(category.id);
    for (const sub of category.subs) {
      if (sub.id !== "other" && (has(sub.nameAr) || has(sub.nameEn))) subs.push({ category: category.id, sub: sub.id });
    }
  }
  const names = [...englishCategoryNames().categories].filter(([, english]) => has(english)).map(([arabic]) => arabic);
  return { purposes, subs, names };
}

export interface NamedRecords {
  id: number;
  name: string;
}

/** The columns search reads, of the entry or of the linked fee's alias. */
type Row = Record<
  "category" | "subCategory" | "description" | "rawText" | "amount" | "contactId" | "walletId" | "counterWalletId" | "purposeCategoryId" | "purposeSubId",
  AnyColumn
>;

/**
 * The condition a row (with its linked fee) meets to be found. Built from `or()` and `and()`, which parenthesize, so it
 * stays inside the owner's filter wherever it is put.
 */
export function ledgerSearchCondition(input: {
  query: string;
  entry: Row;
  fee: Row;
  contacts: readonly NamedRecords[];
  wallets: readonly NamedRecords[];
}): SQL | undefined {
  const { entry, fee } = input;
  const words = searchWords(input.query);
  if (words.length === 0) return sql`FALSE`;
  const haystack = foldedColumns([entry, fee].flatMap((row) => [row.category, row.subCategory, row.description, row.rawText]));
  const idsNamed = (records: readonly NamedRecords[], word: string) =>
    records.filter((record) => foldSearchText(record.name).includes(word)).map((record) => record.id);

  const filedAs = (text: string): Array<SQL | undefined> => {
    const { purposes, subs, names } = categoriesNamed(text);
    return [
      purposes.length ? inArray(entry.purposeCategoryId, purposes) : undefined,
      ...subs.map((found) => and(eq(entry.purposeCategoryId, found.category), eq(entry.purposeSubId, found.sub))),
      names.length ? inArray(entry.category, names) : undefined,
    ];
  };

  const wordFound = (word: string) => {
    const contacts = idsNamed(input.contacts, word);
    const wallets = idsNamed(input.wallets, word);
    const amount = /^\d+(\.\d+)?$/.test(word) ? Number(word).toFixed(2) : null;
    return or(
      ...writtenForms(word).map((form) => sql`${haystack} LIKE ${likeText(form)}`),
      ...(amount ? [sql`ABS(${entry.amount}) = ${amount}`, sql`ABS(${fee.amount}) = ${amount}`] : []),
      ...(contacts.length ? [inArray(entry.contactId, contacts)] : []),
      ...(wallets.length ? [inArray(entry.walletId, wallets), inArray(entry.counterWalletId, wallets)] : []),
      ...filedAs(word),
    );
  };

  // A category's whole name ("Food & drink") also matches as one, whatever its small words match on their own.
  return or(and(...words.map(wordFound)), ...filedAs(words.join(" ")));
}
