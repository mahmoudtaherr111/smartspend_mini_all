/**
 * What the day's AI ceilings would need for the people who use the app: what a person who used AI cost on a day of the
 * last week, times everybody who recorded in the last 30 days, as if they all came on the same day. The console shows
 * it beside the ceilings an admin sets (`ai_daily_cost_cap_usd`, `capture_ai_daily_cost_cap_usd`).
 */
import { and, gt, gte, lt, sql } from "drizzle-orm";
import { aiTokenLedgers, expenseDailyRollups } from "../../db/schema";
import { businessDateKey, startOfBusinessDay } from "../lib/app-time";
import { dailyAiCapUsd } from "../lib/feature-switches";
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
  const [accounts, days] = await Promise.all([
    getDb()
      .select({ count: sql<string>`COUNT(DISTINCT CONCAT(${expenseDailyRollups.userType}, ':', ${expenseDailyRollups.userId}))` })
      .from(expenseDailyRollups)
      .where(and(gt(expenseDailyRollups.txnCount, 0), gte(expenseDailyRollups.day, addDays(businessDateKey(now), -30)))),
    Promise.all([1, 2, 3, 4, 5, 6, 7].map(readDay)),
  ]);
  const activeAccounts = Number(accounts[0]?.count ?? 0);
  const bankCap = Number(settings.capture_ai_daily_cost_cap_usd || settingDefaults().capture_ai_daily_cost_cap_usd) || 0;
  return {
    activeAccounts,
    general: ceilingNeed(dailyAiCapUsd(settings), activeAccounts, days.map((day) => day.general)),
    bank: ceilingNeed(bankCap, activeAccounts, days.map((day) => day.bank)),
  };
}
