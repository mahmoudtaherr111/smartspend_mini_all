import { env } from "./env";

const DATE_PARTS_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();
const DATE_TIME_PARTS_FORMATTER_CACHE = new Map<string, Intl.DateTimeFormat>();

function datePartsFormatter(timeZone = env.APP_TIMEZONE): Intl.DateTimeFormat {
  const cached = DATE_PARTS_FORMATTER_CACHE.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  DATE_PARTS_FORMATTER_CACHE.set(timeZone, formatter);
  return formatter;
}

function dateTimePartsFormatter(timeZone = env.APP_TIMEZONE): Intl.DateTimeFormat {
  const cached = DATE_TIME_PARTS_FORMATTER_CACHE.get(timeZone);
  if (cached) return cached;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  DATE_TIME_PARTS_FORMATTER_CACHE.set(timeZone, formatter);
  return formatter;
}

/** YYYY-MM-DD in the explicit business timezone, independent of host UTC. */
export function businessDateKey(value = new Date(), timeZone = env.APP_TIMEZONE): string {
  const parts = datePartsFormatter(timeZone).formatToParts(value);
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${byType.year}-${byType.month}-${byType.day}`;
}

/** "YYYY-MM-DD HH:mm" in the business timezone: a moment as the user's own clock shows it. */
export function businessTimeLabel(value = new Date(), timeZone = env.APP_TIMEZONE): string {
  let year = "";
  let month = "";
  let day = "";
  let hour = "";
  let minute = "";
  for (const part of dateTimePartsFormatter(timeZone).formatToParts(value)) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
    else if (part.type === "hour") hour = part.value;
    else if (part.type === "minute") minute = part.value;
  }
  return `${year}-${month}-${day} ${hour}:${minute}`;
}

/**
 * UTC instant for the start of a business day.  Iteration handles Cairo's DST
 * transitions without mutating the database/server timezone.
 */
export function startOfBusinessDay(value = new Date(), timeZone = env.APP_TIMEZONE): Date {
  const key = businessDateKey(value, timeZone);
  const [year, month, day] = key.split("-").map(Number);
  const targetUtc = Date.UTC(year, month - 1, day);
  let candidate = new Date(targetUtc);

  for (let index = 0; index < 3; index += 1) {
    const parts = datePartsFormatter(timeZone).formatToParts(candidate);
    const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]));
    const localUtc = Date.UTC(Number(byType.year), Number(byType.month) - 1, Number(byType.day));
    const dayDelta = (localUtc - targetUtc) / 86_400_000;
    if (dayDelta === 0) break;
    candidate = new Date(candidate.getTime() - dayDelta * 86_400_000);
  }

  // Cairo is whole-hour based today.  Find the first instant whose local date
  // is the target date, which remains correct if the zone's offset changes.
  while (businessDateKey(new Date(candidate.getTime() - 60_000), timeZone) === key) {
    candidate = new Date(candidate.getTime() - 60_000);
  }
  while (businessDateKey(candidate, timeZone) !== key) {
    candidate = new Date(candidate.getTime() + 60_000);
  }
  return candidate;
}

export function businessDayRange(value = new Date(), timeZone = env.APP_TIMEZONE) {
  const start = startOfBusinessDay(value, timeZone);
  // Advance from the boundary, not the current instant: adding 36 hours to a
  // late-evening instant can otherwise skip directly to the day after tomorrow.
  const tomorrowReference = new Date(start.getTime() + 36 * 60 * 60 * 1000);
  const nextStart = startOfBusinessDay(tomorrowReference, timeZone);
  return { start, endExclusive: nextStart };
}

/** The current Gregorian calendar month in the configured business timezone. */
export function businessMonthRange(value = new Date(), timeZone = env.APP_TIMEZONE) {
  const [year, month] = businessDateKey(value, timeZone).split("-").map(Number);
  // Noon UTC is safely inside the intended date for every configured deployment
  // timezone; startOfBusinessDay then resolves the exact local boundary.
  const start = startOfBusinessDay(new Date(Date.UTC(year, month - 1, 1, 12)), timeZone);
  const nextStart = startOfBusinessDay(new Date(Date.UTC(year, month, 1, 12)), timeZone);
  return { start, endExclusive: nextStart };
}

/** The Gregorian month "YYYY-MM" in the business timezone, as a range of instants. */
export function businessMonthKeyRange(month: string, timeZone = env.APP_TIMEZONE) {
  const [year, monthNumber] = month.split("-").map(Number);
  // The 15th at noon UTC is inside that month in every configured deployment timezone.
  return businessMonthRange(new Date(Date.UTC(year, monthNumber - 1, 15, 12)), timeZone);
}

/** "YYYY-MM" moved by `delta` months: plain calendar arithmetic, no clock or zone involved. */
export function shiftMonthKey(month: string, delta: number): string {
  const [year, monthNumber] = month.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + delta, 1));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** "YYYY-MM" of the business month before the one `value` falls in: on the 1st at 01:00 Cairo, the month that just ended. */
export function previousBusinessMonth(value = new Date(), timeZone = env.APP_TIMEZONE): string {
  return shiftMonthKey(businessDateKey(value, timeZone).slice(0, 7), -1);
}

/** The day of the week in the business timezone, Sunday = 0 as `Date#getDay`. */
export function businessWeekday(value = new Date(), timeZone = env.APP_TIMEZONE): number {
  const [year, month, day] = businessDateKey(value, timeZone).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * The first instant after a range that ends at `value`, for a `<` comparison. A day without a time
 * ("2026-12-22") is that whole day in the business timezone, so what was recorded today is inside a range that ends
 * today; a value with a time ends the range at that time, itself included.
 */
export function businessRangeEnd(value: string, timeZone = env.APP_TIMEZONE): Date {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!day) return new Date(parseBusinessInstant(value, timeZone).getTime() + 1);
  const next = new Date(Date.UTC(Number(day[1]), Number(day[2]) - 1, Number(day[3]) + 1));
  return parseBusinessInstant(next.toISOString().slice(0, 10), timeZone);
}

const WALL_CLOCK = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/;

/**
 * An instant from a date the client wrote without a time zone ("2026-09-20" or "2026-09-20T23:59:59.999"), read as
 * that wall-clock time in the business timezone. `new Date(...)` reads such a string in the server's own zone, so on
 * a UTC server the calendar's day "2026-09-20" began at 02:00 or 03:00 Cairo time and lost the entries before it.
 * A string with `Z` or an offset names its instant already and is read as it is.
 */
export function parseBusinessInstant(value: string, timeZone = env.APP_TIMEZONE): Date {
  const match = WALL_CLOCK.exec(value.trim());
  if (!match) return new Date(value);
  const [, y, mo, d, h = "0", mi = "0", s = "0", ms = "0"] = match;
  const target = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(ms.padEnd(3, "0")));
  const wallClockOf = (instant: number) => {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    }).formatToParts(new Date(instant));
    const byType = Object.fromEntries(parts.map((part) => [part.type, Number(part.value)]));
    return Date.UTC(byType.year, byType.month - 1, byType.day, byType.hour, byType.minute, byType.second) + (instant % 1000 + 1000) % 1000;
  };
  // The zone's offset at the guess, applied twice so an offset change near the time is settled.
  let guess = target;
  for (let step = 0; step < 2; step += 1) guess -= wallClockOf(guess) - target;
  return new Date(guess);
}

const MAX_RECORDED_AT_PAST_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_RECORDED_AT_FUTURE_MS = 5 * 60 * 1000;

/**
 * Turns a client-supplied writing timestamp (`recordedAt`) into the effective "now" for an offline reading or save,
 * falling back to server [now] when missing, unparseable, more than 30 days old, or more than 5 minutes ahead.
 */
export function resolveRecordedAt(recordedAt: string | undefined, now = new Date()): Date {
  if (!recordedAt) return now;
  const parsed = new Date(recordedAt);
  const ms = parsed.getTime();
  if (!Number.isFinite(ms)) return now;
  const nowMs = now.getTime();
  if (nowMs - ms > MAX_RECORDED_AT_PAST_MS || ms - nowMs > MAX_RECORDED_AT_FUTURE_MS) {
    return now;
  }
  return parsed;
}
