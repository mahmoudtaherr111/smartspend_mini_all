/**
 * The calendar of scheduled cashflows, as pure functions over Cairo day keys ("YYYY-MM-DD"): which due dates fall in
 * a window, what each one still owes after its settlements, and what money is free until the next payday. No
 * database here; `api/services/coach/cashflows.ts` loads the rows and calls these.
 *
 * Rules the tests hold:
 * - A monthly date past a short month's end falls on its last day (the 31st is the 30th in April, the 28th or 29th
 *   in February), and comes back to the 31st the next month. A yearly 29 February is the 28th in other years.
 * - A schedule with no start day has no dated occurrences: its date is unknown, and it is reported as such.
 * - A due date is paid, partly paid, due or overdue from its settlements; an unknown amount is paid by any settlement.
 * - A debt, a dated fee, a fixed plan, a gam3eya and a one-off amount owe every date from their first one, also those that had passed when
 *   they were added (`owedFromStart`): the person entered what they owe, and says which of them they paid.
 * - Rent, bills and subscriptions start on the day they were added: the last due date before it (within 45 days) is
 *   `unconfirmed` until the user links a payment or says it was paid. Whether it was paid is unknown, so it is listed,
 *   never subtracted, never called overdue. Earlier ones are not tracked at all.
 * - The last installment of a debt is what is left of its total, so its dates always add up to the debt.
 * - Money is Decimal: sums of pounds never pick up floating-point pennies.
 * - Shapes (docs/decisions/0051-commitments-ecosystem.md): `fixed` stops after its installments (the count minus the
 *   ones paid before the start day), `schedule` is its own dated payments, `gam3eya` stops after its months, `balance`
 *   with no date is one open due keyed by the day it was added, and `recurring` (or no shape) runs until its end day.
 *   `intervalCount` steps several units at once (every 3 months). A user's change to one date (skip, move, another
 *   amount) is an override keyed by the date the rule computes, so settlements keep their key when a date moves.
 */
import Decimal from "decimal.js";

export type Recurrence = "once" | "weekly" | "monthly" | "yearly";

export interface ScheduleRow {
  id: number;
  kind: string;
  direction: "in" | "out";
  title: string;
  /** Pounds, or null when unknown. */
  amount: string | number | null;
  recurrence: Recurrence;
  startDay: string | null;
  endDay: string | null;
  certainty: "confirmed" | "estimated";
  status: string;
  /**
   * The Cairo day the schedule was added. Due dates before it were never tracked: they are not owed, not overdue,
   * whatever the start day says. Null: tracked from the start day.
   */
  trackedFrom?: string | null;
  /** The Cairo day it was paused or ended; null while active. */
  stoppedOn?: string | null;
  contactId?: number | null;
  contactName?: string | null;
  /** Null: recurring (rows from before shapes). */
  shape?: Shape | null;
  /** Every how many units (3 monthly = quarterly); 1 when absent. */
  intervalCount?: number | null;
  /** Fixed: installments in all; gam3eya: months. */
  occurrenceCount?: number | null;
  /** Fixed: installments paid before `startDay`. */
  paidBeforeCount?: number | null;
  /** Balance: the debt in all. */
  totalAmount?: string | number | null;
  amountVaries?: boolean | null;
  /** A varying amount's estimate from recent payments; used when the date has no amount of its own. */
  estimatedAmount?: number | null;
  items?: ScheduleItem[];
  overrides?: ScheduleOverride[];
  parentId?: number | null;
}

export type Shape = "fixed" | "schedule" | "recurring" | "balance" | "gam3eya";

/** One dated payment of a schedule-shaped commitment. */
export interface ScheduleItem {
  dueDay: string;
  amount: string | number | null;
  label?: string | null;
}

/** The user's change to one computed date. */
export interface ScheduleOverride {
  dueDay: string;
  action: "skip" | "move" | "amount";
  newDay?: string | null;
  amount?: string | number | null;
}

export interface SettlementRow {
  cashflowId: number;
  dueDay: string;
  amount: string | number;
  expenseId: number | null;
  /** The person said this payment was all of the date: it comes to what was paid. */
  closesDue?: boolean;
}

export type DueStatus = "paid" | "partial" | "due" | "overdue" | "unconfirmed" | "skipped";

export interface Occurrence {
  cashflowId: number;
  contactId?: number | null;
  contactName?: string | null;
  title: string;
  kind: string;
  direction: "in" | "out";
  certainty: "confirmed" | "estimated";
  dueDay: string;
  amount: number | null;
  paid: number;
  /** What is still owed (or still to come in); null when the amount is unknown. */
  remaining: number | null;
  status: DueStatus;
  /** The day it is due after the user's move; `dueDay` stays the key settlements use. */
  effectiveDay?: string;
  /** Installment 5 of 12; null for open-ended commitments. */
  number?: number | null;
  total?: number | null;
  /** A schedule item's label ("وديعة صيانة"). */
  label?: string | null;
  /** The amount is an estimate (a varying bill). */
  estimated?: boolean;
  /** A debt with no date: open until paid, never overdue. */
  undated?: boolean;
  shape?: Shape;
}

const DAY_MS = 86_400_000;

/** Real calendar days only; a malformed stored anchor must never enter a recurrence loop. */
export function isCalendarDay(day: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const [y, m, d] = day.split("-").map(Number);
  const instant = new Date(Date.UTC(y, m - 1, d));
  return y >= 1000 && instant.getUTCFullYear() === y && instant.getUTCMonth() + 1 === m && instant.getUTCDate() === d;
}

function parts(day: string): [number, number, number] {
  return [Number(day.slice(0, 4)), Number(day.slice(5, 7)), Number(day.slice(8, 10))];
}

function key(y: number, m: number, d: number): string {
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

function daysInMonth(y: number, m: number): number {
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  return m === 2 && leap ? 29 : MONTH_DAYS[m - 1];
}

export function addDays(day: string, days: number): string {
  const [y, m, d] = parts(day);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  const [a, b, c] = parts(from);
  const [x, y, z] = parts(to);
  return Math.round((Date.UTC(x, y - 1, z) - Date.UTC(a, b - 1, c)) / DAY_MS);
}

/** The due day of the `index`-th month after the anchor, on the anchor's day or the month's last. */
function monthlyDue(anchor: string, index: number): string {
  const [y, m, d] = parts(anchor);
  const total = m - 1 + index;
  const year = y + Math.floor(total / 12);
  const month = (total % 12) + 1;
  return key(year, month, Math.min(d, daysInMonth(year, month)));
}

function yearlyDue(anchor: string, index: number): string {
  const [y, m, d] = parts(anchor);
  return key(y + index, m, Math.min(d, daysInMonth(y + index, m)));
}

type DueRow = Pick<ScheduleRow, "recurrence" | "startDay" | "endDay"> &
  Partial<Pick<ScheduleRow, "shape" | "intervalCount" | "occurrenceCount" | "paidBeforeCount" | "items" | "trackedFrom">>;

interface DueEntry {
  day: string;
  /** 0-based position in the rule's sequence (or in the schedule's items). */
  index: number;
}

function nthDue(row: DueRow, index: number, step: number): string | null {
  const start = row.startDay!;
  switch (row.recurrence) {
    case "once": return index === 0 ? start : null;
    case "weekly": return addDays(start, index * step * 7);
    case "monthly": return monthlyDue(start, index * step);
    case "yearly": return yearlyDue(start, index * step);
  }
  return null;
}

/** How many installments a rule may still produce: the count minus those paid before, or unlimited. */
function countLimit(row: DueRow): number {
  if (row.occurrenceCount == null) return Number.POSITIVE_INFINITY;
  const count = Math.max(0, Math.floor(row.occurrenceCount));
  if (row.shape === "gam3eya") return count;
  if (row.shape === "fixed" || row.shape === "balance") return Math.max(0, count - Math.max(0, Math.floor(row.paidBeforeCount ?? 0)));
  return count;
}

function dueEntries(row: DueRow, from: string, to: string, indexOffset = 0): DueEntry[] {
  if (!isCalendarDay(from) || !isCalendarDay(to) || to < from) return [];
  if (row.shape === "schedule") {
    const days = [...new Set((row.items ?? []).map((item) => item.dueDay).filter(isCalendarDay))].sort();
    return days.map((day, index) => ({ day, index })).filter((entry) => entry.day >= from && entry.day <= to);
  }
  if (row.shape === "balance" && !row.startDay) {
    // A debt "on his own time": one open due, keyed by the day it was added.
    const anchor = row.trackedFrom;
    return anchor && isCalendarDay(anchor) && anchor >= from && anchor <= to ? [{ day: anchor, index: 0 }] : [];
  }
  if (!row.startDay || !isCalendarDay(row.startDay) || (row.endDay && !isCalendarDay(row.endDay))) return [];
  const last = row.endDay && row.endDay < to ? row.endDay : to;
  const step = Math.max(1, Math.floor(row.intervalCount ?? 1));
  const rawLimit = countLimit(row);
  const limit = Number.isFinite(rawLimit) ? Math.max(0, rawLimit - indexOffset) : rawLimit;
  const out: DueEntry[] = [];
  const push = (day: string, index: number) => {
    if (day >= from && day <= last && day >= row.startDay!) out.push({ day, index: index + indexOffset });
  };
  if (row.recurrence === "once") {
    if (limit > 0) push(row.startDay, 0);
    return out;
  }
  // Skip whole units before the window; a counted rule starts from its first installment.
  let first = 0;
  if (!Number.isFinite(limit)) {
    const [sy, sm] = parts(row.startDay);
    const [fy, fm] = parts(from);
    const units = row.recurrence === "weekly" ? Math.floor(daysBetween(row.startDay, from) / 7)
      : row.recurrence === "monthly" ? (fy - sy) * 12 + (fm - sm)
      : fy - sy;
    first = Math.max(0, Math.floor((units - 1) / step));
  }
  for (let index = first; index < limit; index += 1) {
    const day = nthDue(row, index, step);
    if (!day || day > last) break;
    push(day, index);
  }
  return out;
}

/**
 * The first date of a repeating rule strictly after `afterDay`, preserving the rule's anchor day (e.g. the 5th or the
 * 31st). Used when a due day moves on a commitment that already has paid months behind it.
 */
export function nextDueAfter(row: DueRow, afterDay: string): string | null {
  if (!row.startDay || !isCalendarDay(row.startDay) || !isCalendarDay(afterDay) || row.recurrence === "once" || row.shape === "schedule") {
    return null;
  }
  if (row.startDay > afterDay) return row.startDay;
  const step = Math.max(1, Math.floor(row.intervalCount ?? 1));
  const [sy, sm] = parts(row.startDay);
  const [ay, am] = parts(afterDay);
  const units = row.recurrence === "weekly" ? Math.floor(daysBetween(row.startDay, afterDay) / 7)
    : row.recurrence === "monthly" ? (ay - sy) * 12 + (am - sm)
    : ay - sy;
  const start = Math.max(0, Math.floor((units - 1) / step));
  for (let index = start; index < start + 2000; index += 1) {
    const day = nthDue(row, index, step);
    if (!day) return null;
    if (day > afterDay) return day;
  }
  return null;
}

/**
 * Settled dates of a repeating schedule that precede its current `startDay`: kept when the user moves the due day so
 * paid months stay paid and counted plans keep their total count.
 */
export function historicalSettledDays(row: Pick<ScheduleRow, "id" | "recurrence" | "startDay" | "shape">, settlements: SettlementRow[]): string[] {
  if (!row.startDay || !isCalendarDay(row.startDay) || row.recurrence === "once" || row.shape === "schedule") return [];
  const days = new Set<string>();
  for (const settlement of settlements) {
    if (settlement.cashflowId === row.id && isCalendarDay(settlement.dueDay) && settlement.dueDay < row.startDay) {
      days.add(settlement.dueDay);
    }
  }
  return [...days].sort();
}

/** Every due day of a schedule in [from, to], both included: the dates its rule computes, before any override. */
export function dueDays(row: DueRow, from: string, to: string): string[] {
  return dueEntries(row, from, to).map((entry) => entry.day);
}

/** The direction money moves on a due date: a gam3eya's payout row receives, everything else follows its row. */
export function directionOf(row: Pick<ScheduleRow, "direction">): "in" | "out" {
  return row.direction === "in" ? "in" : "out";
}

/**
 * Whether every date counts from the first one, whenever the commitment was added: a debt, dated fees, a fixed plan, a
 * gam3eya and its payout, and an amount due once are what the person entered as owed. The rest (rent, bills, income) counts from the day it
 * was added.
 */
export function owedFromStart(row: Pick<ScheduleRow, "kind" | "recurrence"> & Partial<Pick<ScheduleRow, "shape" | "parentId">>): boolean {
  return row.shape === "fixed" || row.shape === "schedule" || row.shape === "balance" || row.shape === "gam3eya"
    || row.recurrence === "once" || row.kind === "debt" || row.parentId != null;
}

/** A commitment whose dates end: a count, its own dates, one date or an end day. */
export function hasEnd(row: DueRow): boolean {
  return row.shape === "schedule" || row.recurrence === "once" || row.occurrenceCount != null || Boolean(row.endDay)
    || (row.shape === "balance" && !row.startDay);
}

const money = (value: string | number | null | undefined): Decimal | null =>
  value === null || value === undefined || value === "" ? null : new Decimal(value);

interface PaidDate {
  sum: Decimal;
  /** One of its payments was said to be all of it. */
  closed: boolean;
}
const NOTHING_PAID: PaidDate = { sum: new Decimal(0), closed: false };

const paidPerDate = (settlements: SettlementRow[]): Map<string, PaidDate> => {
  const paidBy = new Map<string, PaidDate>();
  for (const settlement of settlements) {
    const id = `${settlement.cashflowId}:${settlement.dueDay}`;
    const before = paidBy.get(id);
    const amount = new Decimal(settlement.amount);
    paidBy.set(id, { sum: before ? before.sum.plus(amount) : amount, closed: before?.closed || settlement.closesDue === true });
  }
  return paidBy;
};

const overridesOf = (row: ScheduleRow): Map<string, ScheduleOverride> =>
  new Map((row.overrides ?? []).filter((item) => isCalendarDay(item.dueDay)).map((item) => [item.dueDay, item]));

const effectiveDayOf = (dueDay: string, change: ScheduleOverride | undefined): string =>
  change?.action === "move" && change.newDay && isCalendarDay(change.newDay) ? change.newDay : dueDay;

/** What one date of a debt in installments asks for: the installment, and the last one whatever is left of the debt. */
function debtInstallment(row: ScheduleRow, index: number): Decimal | null {
  const installment = money(row.amount);
  const total = money(row.totalAmount);
  if (row.shape !== "balance" || !installment || !total || row.occurrenceCount == null) return installment;
  if (index < countLimit(row) - 1) return installment;
  const rest = total.minus(installment.times(index));
  return rest.gt(0) ? rest : installment;
}

/** One computed date: what it asks for, what was paid toward it, what is left and where it stands. */
function occurrenceAt(
  row: ScheduleRow,
  { day: dueDay, index }: DueEntry,
  context: { change: ScheduleOverride | undefined; paid: PaidDate; today: string; untracked: boolean },
): Occurrence {
  const { change, paid: { sum: paid, closed }, today, untracked } = context;
  const effectiveDay = effectiveDayOf(dueDay, change);
  const item = row.shape === "schedule" ? (row.items ?? []).find((candidate) => candidate.dueDay === dueDay) : undefined;
  const undated = row.shape === "balance" && !row.startDay;
  let estimated = false;
  let amount = change && change.action !== "skip" ? money(change.amount) : null;
  if (!amount && item) amount = money(item.amount);
  if (!amount && undated) amount = money(row.totalAmount);
  if (!amount) {
    amount = debtInstallment(row, index);
    // A bill that varies states only a guess: its date is an estimate until it is paid.
    if (amount && row.amountVaries && row.shape !== "schedule") estimated = true;
  }
  if (!amount && row.amountVaries && row.estimatedAmount != null && row.estimatedAmount > 0) {
    amount = new Decimal(row.estimatedAmount);
    estimated = true;
  }
  // What a date came to is what was paid for it: any payment closes an estimate, a payment said to be all of a date
  // closes it, and a late fee is part of its month.
  if (amount && paid.gt(0) && !undated && (estimated || closed || paid.gt(amount))) {
    amount = paid;
    estimated = false;
  }
  const remaining = amount ? Decimal.max(0, amount.minus(paid)) : null;
  const settled = amount ? remaining!.isZero() : paid.gt(0);
  const status: DueStatus = change?.action === "skip" && !settled
    ? "skipped"
    : untracked
      ? "unconfirmed"
      : settled ? "paid" : paid.gt(0) ? "partial" : !undated && effectiveDay < today ? "overdue" : "due";
  const counted = row.shape === "fixed" || (row.shape === "balance" && row.occurrenceCount != null);
  const number = counted ? Math.max(0, Math.floor(row.paidBeforeCount ?? 0)) + index + 1
    : row.shape === "schedule" || row.shape === "gam3eya" ? index + 1 : null;
  const total = row.shape === "schedule" ? new Set((row.items ?? []).map((candidate) => candidate.dueDay)).size
    : counted || row.shape === "gam3eya" ? row.occurrenceCount ?? null : null;
  return {
    cashflowId: row.id,
    contactId: row.contactId ?? null,
    contactName: row.contactName ?? null,
    title: row.title,
    kind: row.kind,
    direction: directionOf(row),
    certainty: row.certainty,
    dueDay,
    amount: amount ? amount.toNumber() : null,
    paid: paid.toNumber(),
    remaining: remaining ? remaining.toNumber() : null,
    status,
    effectiveDay,
    number: row.parentId ? null : number,
    total: row.parentId ? null : total,
    label: item?.label ?? null,
    estimated,
    undated,
    shape: row.shape ?? "recurring",
  };
}

const sortDates = (list: Occurrence[]): Occurrence[] =>
  list.sort((a, b) => (a.effectiveDay ?? a.dueDay).localeCompare(b.effectiveDay ?? b.dueDay) || a.cashflowId - b.cashflowId);

/** The due dates of the active schedules in [from, to], each with what was paid toward it and its status. */
export function occurrences(
  rows: ScheduleRow[],
  settlements: SettlementRow[],
  from: string,
  to: string,
  today: string,
): Occurrence[] {
  const paidBy = paidPerDate(settlements);
  const out: Occurrence[] = [];
  for (const row of rows) {
    if (row.status !== "active") continue;
    // Of the dates before a rent or a bill was added, only the latest (within 45 days) is asked about.
    const trackedFrom = owedFromStart(row) ? null : row.trackedFrom;
    const lastBefore = trackedFrom ? dueDays(row, addDays(trackedFrom, -45), addDays(trackedFrom, -1)).at(-1) ?? null : null;
    const overrides = overridesOf(row);
    const historical = historicalSettledDays(row, settlements);
    const entries: DueEntry[] = [
      ...historical.map((day, index) => ({ day, index })),
      ...dueEntries(row, from, to, historical.length),
    ];
    // A date moved into the window from outside it.
    for (const change of overrides.values()) {
      if (change.action !== "move" || !change.newDay || change.newDay < from || change.newDay > to) continue;
      if (entries.some((entry) => entry.day === change.dueDay)) continue;
      entries.push(...dueEntries(row, change.dueDay, change.dueDay, historical.length));
    }
    for (const entry of entries) {
      const change = overrides.get(entry.day);
      const effectiveDay = effectiveDayOf(entry.day, change);
      if (effectiveDay < from || effectiveDay > to) continue;
      const paid = paidBy.get(`${row.id}:${entry.day}`);
      const untracked = Boolean(trackedFrom && entry.day < trackedFrom && !paid);
      if (untracked && entry.day !== lastBefore) continue;
      out.push(occurrenceAt(row, entry, { change, paid: paid ?? NOTHING_PAID, today, untracked }));
    }
  }
  return sortDates(out);
}

/**
 * One date of a commitment by its key, wherever it was moved and whether or not the commitment was tracked then: what
 * a payment looks up. Null when the rule has no such date.
 */
export function occurrenceOn(row: ScheduleRow, settlements: SettlementRow[], dueDay: string, today: string): Occurrence | null {
  const historical = historicalSettledDays(row, settlements);
  const histIndex = historical.indexOf(dueDay);
  const entry = histIndex >= 0 ? { day: dueDay, index: histIndex } : dueEntries(row, dueDay, dueDay, historical.length)[0];
  if (!entry) return null;
  const paid = paidPerDate(settlements.filter((item) => item.cashflowId === row.id)).get(`${row.id}:${dueDay}`) ?? NOTHING_PAID;
  return occurrenceAt(row, entry, { change: overridesOf(row).get(dueDay), paid, today, untracked: false });
}

/** How far ahead the dates of a commitment without an end are computed. */
const OPEN_ENDED_DAYS = 5 * 366;
/** How far an end day can reach, and how far a counted plan can. */
const END_DAY_REACH = 60 * 366;
const FURTHEST_DAY = "2999-12-31";

/**
 * Every date of one commitment, whatever its status: from its first to its last, or `aheadDays` ahead when it has no
 * end (five years unless the caller shows less), and always as far as its last payment and its next open date. What was
 * paid and what is left are always read from this whole list, never from a window of it.
 */
export function wholeSchedule(row: ScheduleRow, settlements: SettlementRow[], today: string, aheadDays = OPEN_ENDED_DAYS): Occurrence[] {
  const moved = (row.overrides ?? []).flatMap((item) => (item.action === "move" && item.newDay && isCalendarDay(item.newDay) ? [item.newDay] : []));
  const settledDays = settlements.filter((item) => item.cashflowId === row.id).map((item) => item.dueDay);
  const firsts = [row.startDay, row.trackedFrom, ...(row.items ?? []).map((item) => item.dueDay), ...moved, ...settledDays]
    .filter((day): day is string => !!day && isCalendarDay(day)).sort();
  if (!firsts.length) return [];
  const datesTo = (to: string) => {
    const list = occurrences([{ ...row, status: "active" }], settlements, firsts[0], to, today);
    // A stopped rent asks for nothing meanwhile. What is owed in all (a plan, a debt, a gam3eya) stays owed.
    if (row.status === "active" || owedFromStart(row)) return list;
    const stopped = new Set(passedWhileStopped(row, list, today));
    return list.map((item) => (stopped.has(item) ? { ...item, status: "skipped" as const } : item));
  };
  if (row.shape === "schedule" || row.recurrence === "once" || row.occurrenceCount != null) return datesTo(FURTHEST_DAY);
  if (hasEnd(row)) return datesTo(addDays(today, END_DAY_REACH));
  const furthest = addDays(today, OPEN_ENDED_DAYS);
  // A paid date that was moved is on the day it was moved to.
  const overrides = overridesOf(row);
  const paidTo = settlements.map((item) => effectiveDayOf(item.dueDay, overrides.get(item.dueDay)))
    .reduce((last, day) => (day > last ? day : last), addDays(today, aheadDays));
  if (paidTo >= furthest) return datesTo(furthest);
  const list = datesTo(paidTo);
  const open = list.some((item) => item.status !== "paid" && item.status !== "skipped" && item.status !== "unconfirmed");
  return open ? list : datesTo(furthest);
}

/** The dates of [list] that passed since the commitment was stopped, with nothing paid toward them. */
export function passedWhileStopped(row: Pick<ScheduleRow, "stoppedOn">, list: Occurrence[], today: string): Occurrence[] {
  const since = row.stoppedOn;
  if (!since) return [];
  return list.filter((item) => {
    const day = item.effectiveDay ?? item.dueDay;
    return item.status === "overdue" && day >= since && day < today;
  });
}

/**
 * The next day the salary arrives after today, from the profile's salary day, on the month's last day when the month
 * is shorter. On payday itself the next one is next month's.
 */
export function nextPayday(today: string, salaryDay: number | null | undefined): string | null {
  if (!salaryDay || salaryDay < 1 || salaryDay > 31) return null;
  const [y, m] = parts(today);
  const thisMonth = key(y, m, Math.min(salaryDay, daysInMonth(y, m)));
  if (thisMonth > today) return thisMonth;
  const [ny, nm] = m === 12 ? [y + 1, 1] : [y, m + 1];
  return key(ny, nm, Math.min(salaryDay, daysInMonth(ny, nm)));
}

export interface CashPosition {
  today: string;
  /** The day the window ends (exclusive): the next payday, or the first of next month when there is none. */
  until: string;
  untilIsPayday: boolean;
  /** `known`: those with a balance somebody gave. */
  wallets: { total: number; count: number; known: number; oldestObservedDay: string | null; unknownAge: number };
  /** Payments due before `until` that are not paid yet (known amounts). */
  duesKnown: number;
  duesUnknownAmount: Occurrence[];
  /** Due dates from before the schedule was added, not known to be paid or not: to ask about, not subtracted. */
  duesUnconfirmed: Occurrence[];
  /** Older dates nobody marked paid or unpaid, before the latest one of their commitment or a paid one: listed, not counted. */
  unmarked: Occurrence[];
  /** Schedules with no known date: they may fall in the window; not subtracted. */
  undated: Array<{ title: string; amount: number | null; direction: "in" | "out" }>;
  incomeConfirmed: number;
  incomeEstimated: number;
  /** Wallets minus what is due: what the records say is free, before any income. Null while no balance is known. */
  freeBeforeIncome: number | null;
  /** Plus the income the user confirmed will come before `until`. */
  freeWithConfirmedIncome: number | null;
  days: number;
  occurrences: Occurrence[];
}

/**
 * What is free to spend until the next payday, from what the records hold: the wallets as last recorded, minus
 * what is due and not yet paid; confirmed income apart, estimated income apart again. Nothing unknown is counted
 * as zero: an unknown amount or date is listed, not subtracted, and with no known balance nothing is said to be free.
 *
 * Of the dates that passed, a commitment owes the latest one, the ones partly paid and the ones the person said are not
 * paid (`saidUnpaid`). Silence about an older one is no answer: many pay every month and never mark it. Neither is
 * silence about the latest unpaid one once a later date was paid.
 */
export function cashPosition(input: {
  today: string;
  salaryDay: number | null | undefined;
  /** `given`: whether somebody gave the balance; an account the app opened at zero has one nobody gave. */
  wallets: Array<{ balance: string | number | null; observedAt: Date | null; given: boolean }>;
  rows: ScheduleRow[];
  settlements: SettlementRow[];
  /** How far back an unpaid date is still owed; 45 days unless the caller keeps them longer. */
  overdueLookbackDays?: number;
  /** The dates the person said are not paid yet, as `<cashflowId>:<dueDay>`. */
  saidUnpaid?: ReadonlySet<string>;
}): CashPosition {
  const payday = nextPayday(input.today, input.salaryDay);
  const [y, m] = parts(input.today);
  const until = payday ?? (m === 12 ? key(y + 1, 1, 1) : key(y, m + 1, 1));
  const lookback = Math.max(1, Math.floor(input.overdueLookbackDays ?? 45));
  const passed = occurrences(input.rows, input.settlements, addDays(input.today, -lookback), addDays(input.today, -1), input.today);
  const latest = new Map(passed.filter((occurrence) => occurrence.status === "overdue").map((occurrence) => [occurrence.cashflowId, occurrence]));
  const paidUpTo = new Map<number, string>();
  for (const { cashflowId, dueDay } of input.settlements) {
    if (dueDay > (paidUpTo.get(cashflowId) ?? "")) paidUpTo.set(cashflowId, dueDay);
  }
  const unmarked = passed.filter((occurrence) => occurrence.status === "overdue"
    && (latest.get(occurrence.cashflowId) !== occurrence || (paidUpTo.get(occurrence.cashflowId) ?? "") > occurrence.dueDay)
    && !input.saidUnpaid?.has(`${occurrence.cashflowId}:${occurrence.dueDay}`));
  const window = occurrences(input.rows, input.settlements, input.today, addDays(until, -1), input.today)
    .concat(passed.filter((occurrence) => ["overdue", "partial", "unconfirmed"].includes(occurrence.status) && !unmarked.includes(occurrence)))
    // A debt with no date is not due in any window: it is listed with the undated ones.
    .filter((occurrence) => !occurrence.undated);
  const open = (occurrence: Occurrence) => occurrence.status !== "paid" && occurrence.status !== "unconfirmed" && occurrence.status !== "skipped";
  const out = window.filter((occurrence) => occurrence.direction === "out" && open(occurrence));
  const incoming = window.filter((occurrence) => occurrence.direction === "in" && open(occurrence));
  const sum = (list: Occurrence[]) => list.reduce((total, occurrence) => total.plus(occurrence.remaining ?? 0), new Decimal(0));
  const walletTotal = input.wallets.reduce((total, wallet) => total.plus(wallet.balance ?? 0), new Decimal(0));
  const observed = input.wallets.flatMap((wallet) => (wallet.observedAt ? [wallet.observedAt.toISOString().slice(0, 10)] : [])).sort();
  const dues = sum(out.filter((occurrence) => occurrence.remaining !== null));
  const confirmed = sum(incoming.filter((occurrence) => occurrence.certainty === "confirmed"));
  const estimated = sum(incoming.filter((occurrence) => occurrence.certainty === "estimated"));
  const known = input.wallets.filter((wallet) => wallet.given && wallet.balance !== null).length;
  const free = known ? walletTotal.minus(dues) : null;
  return {
    today: input.today,
    until,
    untilIsPayday: Boolean(payday),
    wallets: {
      total: walletTotal.toNumber(),
      count: input.wallets.length,
      known,
      oldestObservedDay: observed[0] ?? null,
      unknownAge: input.wallets.filter((wallet) => !wallet.observedAt).length,
    },
    duesKnown: dues.toNumber(),
    duesUnknownAmount: out.filter((occurrence) => occurrence.remaining === null),
    duesUnconfirmed: window.filter((occurrence) => occurrence.status === "unconfirmed"),
    unmarked,
    undated: input.rows
      .filter((row) => row.status === "active" && !row.startDay && !(row.shape === "schedule" && (row.items ?? []).length > 0))
      .map((row) => ({ title: row.title, amount: money(row.amount)?.toNumber() ?? null, direction: row.direction })),
    incomeConfirmed: confirmed.toNumber(),
    incomeEstimated: estimated.toNumber(),
    freeBeforeIncome: free?.toNumber() ?? null,
    freeWithConfirmedIncome: free?.plus(confirmed).toNumber() ?? null,
    days: Math.max(1, daysBetween(input.today, until)),
    occurrences: window,
  };
}

/**
 * Decides which per-date `amount` overrides to insert or remove when a repeating commitment's price is saved:
 * - Only settled dates keep the price they were billed at (pinned via `amount` override when no override exists), so a
 *   raise never reopens paid months and a lower price never conflicts with them.
 * - Unpaid dates (past, today and future) are never pinned; any stale `amount` override left on an unpaid date up to
 *   `today` is cleared so the new price takes effect immediately.
 */
export function planRepriceOverrides(input: {
  oldAmount: string | number | null;
  newAmount: string | number;
  today: string;
  settledDays: ReadonlySet<string>;
  existingOverrides: ReadonlyArray<{ id: number; dueDay: string; action: string }>;
}): {
  pinDays: string[];
  clearOverrideIds: number[];
  pinnedSettledDays: Set<string>;
} {
  const overrideByDay = new Map(input.existingOverrides.map((item) => [item.dueDay, item]));
  const repriced = input.oldAmount !== null && !new Decimal(input.oldAmount).eq(input.newAmount);
  const pinDays: string[] = [];
  const pinnedSettledDays = new Set<string>();
  for (const dueDay of input.settledDays) {
    const existing = overrideByDay.get(dueDay);
    if (existing?.action === "amount") {
      pinnedSettledDays.add(dueDay);
    } else if (repriced && !existing) {
      pinDays.push(dueDay);
      pinnedSettledDays.add(dueDay);
    }
  }
  const clearOverrideIds = input.existingOverrides
    .filter((item) => item.action === "amount" && item.dueDay <= input.today && !input.settledDays.has(item.dueDay))
    .map((item) => item.id);
  return { pinDays, clearOverrideIds, pinnedSettledDays };
}
