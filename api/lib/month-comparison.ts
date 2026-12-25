/**
 * One comparison of a month's spending with the month before (both as the person counts months, payday to payday).
 * A month still running is compared over the same number of days of the month before; a finished one as a whole.
 * Days are Cairo ledger days, "YYYY-MM-DD".
 */
export interface MonthComparison {
  /** Days compared so far, or null when whole months are compared. */
  days: number | null;
  current: number;
  previous: number;
  /** Whole percent, or null when the month before has nothing to compare with. */
  changePercent: number | null;
}

type DayTotal = { day: string; expense: number };
type DayRange = { startDay: string; endDay: string };

const dayNumber = (day: string) => Date.parse(`${day}T00:00:00Z`) / 86_400_000;
const dayString = (value: number) => new Date(value * 86_400_000).toISOString().slice(0, 10);

export function compareWithMonthBefore(input: {
  today: string;
  period: DayRange;
  before: DayRange;
  currentDays: readonly DayTotal[];
  beforeDays: readonly DayTotal[];
}): MonthComparison {
  const { today, period, before } = input;
  const running = today >= period.startDay && today <= period.endDay;
  const days = running ? dayNumber(today) - dayNumber(period.startDay) + 1 : null;
  const upTo = (rows: readonly DayTotal[], last: string) =>
    Math.round(rows.filter((row) => row.day <= last).reduce((sum, row) => sum + row.expense, 0) * 100) / 100;
  const current = upTo(input.currentDays, running ? today : period.endDay);
  // A shorter month before ends at its own last day.
  const lastBefore = days === null ? before.endDay : dayString(dayNumber(before.startDay) + days - 1);
  const previous = upTo(input.beforeDays, lastBefore < before.endDay ? lastBefore : before.endDay);
  return {
    days,
    current,
    previous,
    changePercent: previous > 0 ? Math.round(((current - previous) / previous) * 100) : null,
  };
}
