/**
 * What the day's AI ceilings would need for the people who use the app: what a person who used AI cost on a day of the
 * last week, times everybody who recorded in the last 30 days, as if they all came on the same day. The console shows
 * it beside the ceilings an admin sets (`ai_daily_cost_cap_usd`, `capture_ai_daily_cost_cap_usd`).
 *
 * The tables are large, so they are read one query at a time and each answer is kept: a finished day does not change.
 */
import { and, gte, lt, sql } from "drizzle-orm";
import { aiTokenLedgers, expenseDailyRollups } from "../../db/schema";
import { businessDateKey, startOfBusinessDay } from "../lib/app-time";
import { dailyAiCapUsd } from "../lib/feature-switches";
import { withCache } from "../lib/redis-client";
import { settingDefaults } from "../lib/system-settings-registry";
import { getDb } from "../queries/connection";
import { addDays } from "./coach/schedule";

export interface CeilingNeed {
  capUsd: number;
  /** What a person who used it cost on an ordinary day; null when nobody has yet. */
  personDayUsd: number | null;
  /** The dearest day of the last seven. */
  highestDayUsd: number;
  neededUsd: number | null;
  /** The ceiling would stop people on a day all of them came. */
  short: boolean;
}

export function ceilingNeed(capUsd: number, activeAccounts: number, days: Array<{ usd: number; people: number }>): CeilingNeed {
  const people = days.reduce((sum, day) => sum + day.people, 0);
  const personDayUsd = people > 0 ? days.reduce((sum, day) => sum + day.usd, 0) / people : null;
  const highestDayUsd = Math.max(0, ...days.map((day) => day.usd));
  const neededUsd = personDayUsd === null ? null : Math.max(highestDayUsd, personDayUsd * activeAccounts);
  return { capUsd, personDayUsd, highestDayUsd, neededUsd, short: capUsd > 0 && neededUsd !== null && neededUsd > capUsd };
}

/** Accounts with an entry in the last 30 days, from the index on the day alone: it holds the owner too. */
async function countActiveAccounts(now: Date): Promise<number> {
  const recorders = getDb()
    .selectDistinct({ userId: expenseDailyRollups.userId, userType: expenseDailyRollups.userType })
    .from(expenseDailyRollups)
    .where(gte(expenseDailyRollups.day, addDays(businessDateKey(now), -30)))
    .as("recorders");
  const [row] = await getDb().select({ count: sql<string>`COUNT(*)` }).from(recorders);
  return Number(row?.count ?? 0);
}

export async function loadAiCeilingNeeds(settings: Record<string, string>, now = new Date()) {
  const noon = startOfBusinessDay(now).getTime() + 12 * 3_600_000;
  const isBank = sql`${aiTokenLedgers.channel} = 'capture'`;
  const person = sql`CONCAT(${aiTokenLedgers.userType}, ':', ${aiTokenLedgers.userId})`;
  const readDay = async (daysAgo: number) => {
    const from = startOfBusinessDay(new Date(noon - daysAgo * 86_400_000));
    const to = startOfBusinessDay(new Date(noon - (daysAgo - 1) * 86_400_000));
    const [row] = await getDb()
      .select({
        generalUsd: sql<string>`COALESCE(SUM(IF(${isBank}, 0, ${aiTokenLedgers.costUsd})), 0)`,
        generalPeople: sql<string>`COUNT(DISTINCT IF(${isBank}, NULL, ${person}))`,
        bankUsd: sql<string>`COALESCE(SUM(IF(${isBank}, ${aiTokenLedgers.costUsd}, 0)), 0)`,
        bankPeople: sql<string>`COUNT(DISTINCT IF(${isBank}, ${person}, NULL))`,
      })
      .from(aiTokenLedgers)
      .where(
        and(
          gte(aiTokenLedgers.createdAt, from),
          lt(aiTokenLedgers.createdAt, to),
          // Calls have a ceiling of their own.
          sql`${aiTokenLedgers.channel} <> 'voice'`,
          sql`${aiTokenLedgers.channel} NOT LIKE ${"voice\\_%"}`,
        ),
      );
    return {
      general: { usd: Number(row?.generalUsd ?? 0), people: Number(row?.generalPeople ?? 0) },
      bank: { usd: Number(row?.bankUsd ?? 0), people: Number(row?.bankPeople ?? 0) },
    };
  };
  const activeAccounts = await withCache(`admin:active-accounts:${businessDateKey(now)}`, 3_600, () => countActiveAccounts(now));
  const days: Array<Awaited<ReturnType<typeof readDay>>> = [];
  for (let daysAgo = 1; daysAgo <= 7; daysAgo += 1) {
    const day = businessDateKey(new Date(noon - daysAgo * 86_400_000));
    days.push(await withCache(`admin:ai-day-cost:${day}`, 8 * 86_400, () => readDay(daysAgo)));
  }
  const bankCap = Number(settings.capture_ai_daily_cost_cap_usd || settingDefaults().capture_ai_daily_cost_cap_usd) || 0;
  return {
    activeAccounts,
    general: ceilingNeed(dailyAiCapUsd(settings), activeAccounts, days.map((day) => day.general)),
    bank: ceilingNeed(bankCap, activeAccounts, days.map((day) => day.bank)),
  };
}
