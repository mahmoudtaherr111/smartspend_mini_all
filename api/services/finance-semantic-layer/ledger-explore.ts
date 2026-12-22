/**
 * Any question about the recorded entries: filtered, counted, averaged, sorted and grouped by code. The other readers
 * total a period or list its newest rows, so "the biggest entry" and "how many times" had no right answer (2026-12-22:
 * the biggest of the cycle was answered 1,600 while the records held 3,162).
 */
import { financialBucket } from "../../../contracts/ledger-movement";
import { businessDateKey } from "../../lib/app-time";
import { arabicDisplayName, canonicalCategoryId, comparableArabic } from "../../lib/category-registry";
import { financeRowCategoryName, financeRowMatchesCategory, namedPurpose } from "./category-matcher";
import { arabicDay } from "./money-picture";
import { normalizeLookupText, rowText, type ExpenseRow } from "./resolvers";
import { amountOf } from "./row-aggregators";

export const MEASURES = ["list", "sum", "count", "average", "largest", "smallest"] as const;
export const KINDS = ["expense", "income", "transfer", "investment", "all"] as const;
export const GROUPINGS = ["category", "merchant", "day", "weekday", "week", "month"] as const;
/** In the order of `Date.getUTCDay`. */
export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;

export type Measure = (typeof MEASURES)[number];
export type Kind = (typeof KINDS)[number];
export type Grouping = (typeof GROUPINGS)[number];
export type Weekday = (typeof WEEKDAYS)[number];

export interface ExploreQuery {
  measure: Measure;
  kind: Kind;
  /** The first and last Cairo day of the question, YYYY-MM-DD. */
  from: string;
  to: string;
  /** The days the average a day runs over, when not all of them have passed or were recorded. */
  daysFrom?: string;
  daysTo?: string;
  category?: string;
  search?: string;
  /** Rows naming the same catalog brand as `search`, however they were written. */
  brandNames?: (row: ExpenseRow) => boolean;
  weekdays?: Weekday[];
  minAmount?: number;
  maxAmount?: number;
  groupBy?: Grouping;
  limit: number;
}

export interface ExploreEntry {
  label: string;
  /** Always positive; `refund` says the money came back. */
  amount: number;
  day: string;
  category: string;
  refund: boolean;
}

export interface ExploreGroup {
  label: string;
  sum: number;
  count: number;
  average: number;
}

export interface ExploreResult {
  /** Entries that matched, refunds included: zero means nothing is recorded for the question. */
  matched: number;
  /** Refunds are money back: taken off the sum, never counted. */
  sum: number;
  count: number;
  average: number;
  perDay: number;
  entries: ExploreEntry[];
  /** By time for days, weeks and months, else by the measure. */
  groups: ExploreGroup[];
  /** The group the measure points at (the lowest for `smallest`), kept among the groups shown. */
  peak?: ExploreGroup;
}

const KIND_NAMES: Record<string, string> = { expense: "مصروف", income: "دخل", transfer: "تحويلات", investment: "استثمارات" };
const WEEKDAY_NAMES = ["الأحد", "الإثنين", "الثلاثاء", "الأربعاء", "الخميس", "الجمعة", "السبت"];
const DAY_MS = 86_400_000;

const round = (value: number) => Math.round(value * 100) / 100;
const utcDay = (key: string) => new Date(`${key}T00:00:00Z`);
const weekdayOf = (key: string) => utcDay(key).getUTCDay();

/** The entry's own words, else its category. A bank purchase is named by the shop, not by «شراء · X · bank». */
function entryLabel(row: ExpenseRow): string {
  const text = row.description?.trim() ?? "";
  const bank = /^(?:شراء(?: أونلاين| من بره)?|دفع فاتورة) · ([^·]+)/.exec(text);
  return (bank ? bank[1].trim() : text).slice(0, 60) || financeRowCategoryName(row);
}

/** The words without their article, so a name is compared as it is said. */
const bare = (text: string) =>
  comparableArabic(text)
    .trim()
    .split(" ")
    .map((word) => word.replace(/^(و?)ال(?=\S{2})/, "$1"))
    .join(" ");

/** True for a category's own name ("أكل", «الأكل والشرب»), not a shop or word that only leads to one («طلبات»). */
function namesCategory(word: string): boolean {
  if (namedPurpose(word)) return true;
  const id = canonicalCategoryId(word);
  return id !== "uncategorized" && bare(arabicDisplayName(id)).includes(bare(word));
}

/**
 * The category and the words as the user meant them: a category's name sent as words to search is that category, and
 * a shop sent as a category is searched, so «طلبات» is never answered with all food.
 */
function filtersOf(rows: ExpenseRow[], query: ExploreQuery): Array<(row: ExpenseRow) => boolean> {
  const textOf = (word: string) => {
    const needle = normalizeLookupText(word).replace(/\s+/g, "");
    return (row: ExpenseRow) => rowText(row).includes(needle) || Boolean(query.brandNames?.(row));
  };
  let { category, search } = query;
  if (!category && search && namesCategory(search)) [category, search] = [search, undefined];
  const filters: Array<(row: ExpenseRow) => boolean> = [];
  if (search) filters.push(textOf(search));
  if (category) {
    const named = category;
    const shop = !namesCategory(named) && rows.some(textOf(named));
    filters.push(shop ? textOf(named) : (row) => financeRowMatchesCategory(row, named));
  }
  return filters;
}

/** The Cairo days of the question, only the asked weekdays when some are named. */
function daysBetween(query: ExploreQuery): number {
  let days = 0;
  const last = utcDay(query.daysTo ?? query.to).getTime();
  for (let at = utcDay(query.daysFrom ?? query.from).getTime(); at <= last; at += DAY_MS) {
    if (!query.weekdays?.length || query.weekdays.includes(WEEKDAYS[new Date(at).getUTCDay()])) days += 1;
  }
  return Math.max(1, days);
}

interface Picked {
  row: ExpenseRow;
  day: string;
  amount: number;
}

function groupKey(picked: Picked, groupBy: Grouping | "kind"): { key: string; label: string } {
  const { row, day } = picked;
  if (groupBy === "kind") {
    const kind = financialBucket(row);
    return { key: kind, label: KIND_NAMES[kind] ?? kind };
  }
  if (groupBy === "category") {
    const name = financeRowCategoryName(row);
    return { key: name, label: name };
  }
  if (groupBy === "merchant") {
    const name = row.placeHint?.trim() || entryLabel(row);
    return { key: comparableArabic(name), label: name };
  }
  if (groupBy === "weekday") return { key: String(weekdayOf(day)), label: WEEKDAY_NAMES[weekdayOf(day)] };
  if (groupBy === "month") {
    const month = day.slice(0, 7);
    return { key: month, label: `${arabicDay(`${month}-01`).slice(2)} ${month.slice(0, 4)}` };
  }
  if (groupBy === "week") {
    // Monday, as the finance layer's weeks start.
    const start = new Date(utcDay(day).getTime() - ((weekdayOf(day) + 6) % 7) * DAY_MS).toISOString().slice(0, 10);
    return { key: start, label: `أسبوع ${arabicDay(start)}` };
  }
  return { key: day, label: arabicDay(day) };
}

function groupsOf(picked: Picked[], groupBy: Grouping | "kind", query: ExploreQuery): Pick<ExploreResult, "groups" | "peak"> {
  const map = new Map<string, { key: string; label: string; sum: number; bought: number; count: number }>();
  for (const item of picked) {
    const { key, label } = groupKey(item, groupBy);
    const group = map.get(key) ?? { key, label, sum: 0, bought: 0, count: 0 };
    group.sum += item.amount;
    if (item.amount >= 0) {
      group.bought += item.amount;
      group.count += 1;
    }
    map.set(key, group);
  }
  // In the order of their keys, which is the order of time for days, weeks and months.
  const all = [...map.values()].sort((a, b) => a.key.localeCompare(b.key)).map((group) => ({
    label: group.label,
    sum: round(group.sum),
    count: group.count,
    average: group.count ? round(group.bought / group.count) : 0,
  }));
  const by = query.measure === "count" ? "count" : query.measure === "average" ? "average" : "sum";
  const ranked = [...all].sort((a, b) => (query.measure === "smallest" ? a[by] - b[by] : b[by] - a[by]));
  const peak = ranked[0];
  let shown = ranked.slice(0, query.limit);
  if (groupBy === "day" || groupBy === "week" || groupBy === "month") {
    shown = all.slice(-query.limit);
    // The latest ones are shown; the answer to "which was the highest" must be among them.
    if (peak && !shown.includes(peak)) shown = [peak, ...shown.slice(1)];
  }
  return { groups: shown, ...(peak ? { peak } : {}) };
}

export function exploreRows(rows: ExpenseRow[], query: ExploreQuery): ExploreResult {
  const filters = filtersOf(rows, query);
  const picked: Picked[] = rows
    .map((row) => ({ row, day: businessDateKey(new Date(row.date)), amount: amountOf(row) }))
    .filter(({ row, day, amount }) => {
      const bucket = financialBucket(row);
      if (bucket === "unknown" || (query.kind !== "all" && bucket !== query.kind)) return false;
      if (day < query.from || day > query.to) return false;
      if (query.weekdays?.length && !query.weekdays.includes(WEEKDAYS[weekdayOf(day)])) return false;
      if (query.minAmount !== undefined && Math.abs(amount) < query.minAmount) return false;
      if (query.maxAmount !== undefined && Math.abs(amount) > query.maxAmount) return false;
      return filters.every((matches) => matches(row));
    });
  // A refund is a negative expense: it lowers the total, as in the finance layer's totals, and is never a purchase.
  const bought = picked.filter((item) => item.amount >= 0);
  const sum = round(picked.reduce((total, item) => total + item.amount, 0));
  const spentOnPurchases = bought.reduce((total, item) => total + item.amount, 0);

  const sized = query.measure === "largest" || query.measure === "smallest";
  const ordered = [...(sized ? bought : picked)].sort((a, b) => {
    const size = query.measure === "largest" ? b.amount - a.amount : query.measure === "smallest" ? a.amount - b.amount : 0;
    return size || new Date(b.row.date).getTime() - new Date(a.row.date).getTime();
  });
  const entries = ordered.slice(0, query.limit).map(({ row, day, amount }) => ({
    label: amount < 0 ? `مرتجع · ${entryLabel(row)}` : entryLabel(row),
    amount: Math.abs(amount),
    day,
    category: financeRowCategoryName(row),
    refund: amount < 0,
  }));

  // Money in and money out are never added into one figure: all kinds together are totalled kind by kind.
  const groupBy = query.groupBy ?? (query.kind === "all" && (query.measure === "sum" || query.measure === "average") ? "kind" : undefined);
  return {
    matched: picked.length,
    sum,
    count: bought.length,
    average: bought.length ? round(spentOnPurchases / bought.length) : 0,
    perDay: round(sum / daysBetween(query)),
    entries,
    ...(groupBy ? groupsOf(picked, groupBy, query) : { groups: [] }),
  };
}
