/**
 * When a bank message says its payment happened. A phone that was off, or had no signal, gets the message days later,
 * and the payment belongs to the day it was made, not to the day the phone heard of it. Only the digits of a date are
 * read, never words, so it holds for any bank.
 */
import { businessDateKey, parseBusinessInstant } from "../app-time";
import { datesIn, type WrittenDate } from "../anonymizer";
import { CAPTURE_SIGNAL_MAX_AGE_DAYS } from "../../../contracts/capture-intake";

const DAY_MS = 24 * 3600 * 1000;
const two = (value: number) => String(value).padStart(2, "0");

/** The day as a "YYYY-MM-DD" key, or null when the calendar has no such day. */
function keyOf(year: number, month: number, day: number): string | null {
  const at = new Date(Date.UTC(year, month - 1, day));
  return at.getUTCMonth() === month - 1 && at.getUTCDate() === day ? `${year}-${two(month)}-${two(day)}` : null;
}

/**
 * The moment the text states, when it is an earlier day than the one the phone received it on and within the days a
 * signal is taken. Null when it states no date, more than one day, the day of receipt, a later or a much older one: the
 * time of receipt then stands. A date like 12/11 whose month-first reading is the day of receipt or the day before it is
 * that day, so it moves nothing. Without a clock time beside it, the moment is noon UTC: how the ledger marks an entry whose
 * day alone is known (`entriesSinceBalance` in `api/services/wallet-balance-now.ts`).
 *
 * It dates the payment. Which message came first, for a balance or to match two messages, is told by the time of receipt.
 */
export function statedMoment(text: string, receivedAt: Date): { at: Date; withTime: boolean } | null {
  const received = businessDateKey(receivedAt);
  const dayBefore = businessDateKey(new Date(receivedAt.getTime() - DAY_MS));
  const days = new Map<string, WrittenDate>();
  for (const date of datesIn(text)) {
    const key = keyOf(date.year, date.month, date.day);
    if (!key) continue;
    const other = date.monthMayComeFirst ? keyOf(date.year, date.day, date.month) : null;
    if (key !== received && (other === received || (other === dayBefore && key !== dayBefore))) return null;
    if (!days.get(key)?.time) days.set(key, date);
  }
  if (days.size !== 1) return null;
  const [[key, date]] = days;
  if (key >= received) return null;
  const at = date.time ? parseBusinessInstant(`${key}T${date.time}`) : new Date(`${key}T12:00:00.000Z`);
  if (Number.isNaN(at.getTime()) || receivedAt.getTime() - at.getTime() > CAPTURE_SIGNAL_MAX_AGE_DAYS * DAY_MS) return null;
  return { at, withTime: date.time !== null };
}
