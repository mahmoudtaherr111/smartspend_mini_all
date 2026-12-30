/**
 * The nightly check of the daily totals (§3.2). It compares the days written since the last run, which the writer left
 * in `ledger_day_checks`, so what it reads grows with the day's saves and not with the number of accounts. Beside
 * them, each account has its recent days compared once in thirty nights, whatever wrote to them.
 */
import { and, asc, eq, gt, or, sql } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { ledgerDayChecks, localUsers, users } from "../../db/schema";
import { businessDateKey } from "../lib/app-time";
import { createLogger } from "../lib/log";
import { db } from "../queries/connection";
import { addDays } from "../services/coach/schedule";
import { toDayString } from "../services/expense-rollups";
import { reconcileRollupsForRange } from "../services/rollup-reconciliation";

const log = createLogger("rollup-reconciliation");

/** Every account's turn comes round after this many nights; its recent days must reach further back than that. */
const TURN_NIGHTS = 30;
const PAGE = 2_000;
/** Accounts compared at the same time: a few, so the night's other work keeps its connections. */
const AT_ONCE = 4;

export interface RollupReconciliationJobResult {
  usersProcessed: number;
  driftCount: number;
  totalRepairedDays: number;
  failed: number;
  durationMs: number;
}

/** Consecutive days as spans, so a week of saves is one read. */
export function daySpans(days: string[]): Array<{ from: string; to: string }> {
  const spans: Array<{ from: string; to: string }> = [];
  for (const day of [...days].sort()) {
    const last = spans.at(-1);
    if (last && (day === last.to || day === addDays(last.to, 1))) last.to = day;
    else spans.push({ from: day, to: day });
  }
  return spans;
}

async function fewAtATime<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += AT_ONCE) await Promise.all(items.slice(i, i + AT_ONCE).map(work));
}

export async function runRollupReconciliationJob(options: { trailingDays?: number; now?: Date } = {}): Promise<RollupReconciliationJobResult> {
  const startTime = performance.now();
  const now = options.now ?? new Date();
  const today = businessDateKey(now);
  const checked = new Set<string>();
  let driftCount = 0;
  let totalRepairedDays = 0;
  let failed = 0;

  const check = async (userId: number, userType: string, spans: Array<{ from: string; to: string }>) => {
    let repaired = 0;
    try {
      for (const span of spans) repaired += (await reconcileRollupsForRange(userId, userType, span.from, span.to)).repairedDays;
      checked.add(`${userType}:${userId}`);
    } catch (err) {
      // An account deleted meanwhile has no totals to check, and its marks went with it.
      if (err instanceof TRPCError && err.code === "UNAUTHORIZED") {
        await db.delete(ledgerDayChecks).where(and(eq(ledgerDayChecks.userId, userId), eq(ledgerDayChecks.userType, userType)));
      } else {
        failed++;
        log.error({ err, event: "rollup.check_failed", userId, userType }, "Daily totals could not be checked");
      }
    }
    if (repaired > 0) {
      driftCount++;
      totalRepairedDays += repaired;
      log.warn({ event: "rollup.repaired", userId, userType, days: repaired }, "Daily totals differed from the ledger and were rewritten");
    }
  };

  // The days written since the last run, one page of accounts after another.
  let after = { userId: 0, userType: "" };
  for (;;) {
    const accounts = await db.selectDistinct({ userId: ledgerDayChecks.userId, userType: ledgerDayChecks.userType }).from(ledgerDayChecks)
      .where(or(gt(ledgerDayChecks.userId, after.userId), and(eq(ledgerDayChecks.userId, after.userId), gt(ledgerDayChecks.userType, after.userType))))
      .orderBy(asc(ledgerDayChecks.userId), asc(ledgerDayChecks.userType)).limit(PAGE);
    await fewAtATime(accounts, async (account) => {
      const days = await db.select({ day: ledgerDayChecks.day }).from(ledgerDayChecks)
        .where(and(eq(ledgerDayChecks.userId, account.userId), eq(ledgerDayChecks.userType, account.userType)));
      await check(account.userId, account.userType, daySpans(days.map((row) => toDayString(row.day))));
    });
    if (accounts.length < PAGE) break;
    after = accounts[accounts.length - 1];
  }

  const turn = Math.floor(Date.parse(`${today}T00:00:00Z`) / 86_400_000) % TURN_NIGHTS;
  const recent = [{ from: addDays(today, -(options.trailingDays ?? TURN_NIGHTS * 2)), to: today }];
  for (const [userType, table] of [["oauth", users], ["local", localUsers]] as const) {
    let last = 0;
    for (;;) {
      const accounts = await db.select({ id: table.id }).from(table).where(and(gt(table.id, last), sql`MOD(${table.id}, ${TURN_NIGHTS}) = ${turn}`)).orderBy(asc(table.id)).limit(PAGE);
      await fewAtATime(accounts, (account) => check(account.id, userType, recent));
      if (accounts.length < PAGE) break;
      last = accounts[accounts.length - 1].id;
    }
  }

  const durationMs = Math.round(performance.now() - startTime);
  log.info({ event: "rollup.check_done", accounts: checked.size, drift: driftCount, days: totalRepairedDays, failed, durationMs }, "Daily totals checked");
  return { usersProcessed: checked.size, driftCount, totalRepairedDays, failed, durationMs };
}
