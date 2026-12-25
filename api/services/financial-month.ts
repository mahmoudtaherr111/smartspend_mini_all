/**
 * The financial month: with a payday on day X it runs from day X to the day before the next payday (day 5: "May" is
 * May 5 to June 4), without one it is the calendar month. Days are Cairo days (golden rule 6).
 */
import { shiftMonthKey, startOfBusinessDay } from "../lib/app-time";

/**
 * A report's month and the one before it, as Cairo days: payday to the day before the next payday with a salary day,
 * the calendar month without one. `days` counts the month's Cairo days, for the daily average.
 */
export function reportPeriod(calendarMonth: string, salaryDay: number | null | undefined) {
  const current = getFinancialMonthDayRange(calendarMonth, salaryDay);
  const previous = getFinancialMonthDayRange(shiftMonthKey(calendarMonth, -1), salaryDay);
  const days = (Date.parse(`${current.endDay}T00:00:00Z`) - Date.parse(`${current.startDay}T00:00:00Z`)) / 86_400_000 + 1;
  return { current, previous, days };
}

export interface FinancialMonthDayRange {
  startDay: string; // "YYYY-MM-DD"
  endDay: string;   // "YYYY-MM-DD"
  startUtc: Date;   // Start boundary in UTC for expenses.date query (inclusive)
  endUtc: Date;     // End boundary in UTC for expenses.date query (exclusive)
}

/**
 * Returns exact Cairo business day boundaries for a financial month cycle.
 * Guarantees 1:1 parity between day-grain rollups (expenseDailyRollups.day)
 * and raw ledger timestamps (expenses.date).
 */
export function getFinancialMonthDayRange(
  calendarMonth: string,
  salaryDay: number | null | undefined,
): FinancialMonthDayRange {
  const [year, month] = calendarMonth.split("-").map(Number);
  let startDay: string;
  let endDay: string;

  if (!salaryDay || salaryDay <= 1) {
    const daysInMonth = new Date(year, month, 0).getDate();
    startDay = `${calendarMonth}-01`;
    endDay = `${calendarMonth}-${String(daysInMonth).padStart(2, "0")}`;
  } else {
    const daysInMonth = new Date(year, month, 0).getDate();
    const clampedStart = Math.min(salaryDay, daysInMonth);
    startDay = `${year}-${String(month).padStart(2, "0")}-${String(clampedStart).padStart(2, "0")}`;

    const nextMonth = month === 12 ? 1 : month + 1;
    const nextYear = month === 12 ? year + 1 : year;
    const daysInNextMonth = new Date(nextYear, nextMonth, 0).getDate();
    const clampedNextSalary = Math.min(salaryDay, daysInNextMonth);
    endDay = `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(clampedNextSalary - 1).padStart(2, "0")}`;
  }

  // Exact Cairo business day boundaries in UTC for raw ledger datetime queries
  const [sY, sM, sD] = startDay.split("-").map(Number);
  const startUtc = startOfBusinessDay(new Date(Date.UTC(sY, sM - 1, sD, 12)));

  const [eY, eM, eD] = endDay.split("-").map(Number);
  const nextDayNoon = new Date(Date.UTC(eY, eM - 1, eD + 1, 12));
  const endUtc = startOfBusinessDay(nextDayNoon);

  return { startDay, endDay, startUtc, endUtc };
}

/**
 * The financial month key ("YYYY-MM") that contains Cairo calendar day `dayKey` ("YYYY-MM-DD").
 * Matches `getFinancialMonthDayRange`: when `salaryDay > 1`, days before the clamped salary day
 * belong to the previous month's cycle.
 */
export function financialMonthKeyForDay(
  dayKey: string,
  salaryDay: number | null | undefined,
): string {
  const [year, month, day] = dayKey.split("-").map(Number);
  const calendarMonth = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}`;
  if (!salaryDay || salaryDay <= 1) return calendarMonth;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const clampedSalaryDay = Math.min(salaryDay, daysInMonth);
  return day < clampedSalaryDay ? shiftMonthKey(calendarMonth, -1) : calendarMonth;
}

