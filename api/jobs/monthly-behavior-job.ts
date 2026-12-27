import { and, asc, gt, gte } from "drizzle-orm";
import { localUsers, users } from "../../db/schema";
import { db } from "../queries/connection";
import { createLogger } from "../lib/log";
import { refreshMonthlyInferences } from "../profile-router";
import { businessMonthKeyRange, previousBusinessMonth, shiftMonthKey } from "../lib/app-time";
import { schedulerIsStopping } from "../services/scheduler-lock";

const log = createLogger("monthly-behavior-job");
const PAGE = 500;

export interface MonthlyBehaviorJobResult {
  month: string;
  usersProcessed: number;
  errors: number;
  ok: number;
  failed: number;
  durationMs: number;
}

/**
 * On the 1st of a month, refreshes what each active account's last closed month says about how they spend: the
 * calendar month that ended, or the last whole one from payday to payday. Lists candidates from account activity
 * timestamps (`last_streak_at`) in pages rather than scanning `expenses`.
 */
export async function runMonthlyBehaviorJob(options: {
  month?: string;
} = {}): Promise<MonthlyBehaviorJobResult> {
  const startTime = performance.now();
  const targetMonth = options.month ?? previousBusinessMonth();
  const from = businessMonthKeyRange(shiftMonthKey(targetMonth, -1)).start;

  log.info({ event: "monthly_behavior.start", month: targetMonth }, "Generating monthly behavior snapshots");

  let processed = 0;
  let errors = 0;

  for (const [userType, table] of [["oauth", users], ["local", localUsers]] as const) {
    let lastId = 0;
    while (!schedulerIsStopping()) {
      const batch = await db
        .select({ id: table.id })
        .from(table)
        .where(and(gt(table.id, lastId), gte(table.lastStreakAt, from)))
        .orderBy(asc(table.id))
        .limit(PAGE);
      if (batch.length === 0) break;
      lastId = batch[batch.length - 1].id;
      for (const account of batch) {
        if (schedulerIsStopping()) break;
        try {
          await refreshMonthlyInferences(account.id, userType, options.month);
          processed++;
        } catch (err) {
          errors++;
          log.warn({ event: "monthly_behavior.user_failed", userType, userId: account.id, err }, "Failed to generate monthly behavior snapshot");
        }
      }
      if (batch.length < PAGE) break;
    }
  }

  const durationMs = Math.round(performance.now() - startTime);
  log.info({ event: "monthly_behavior.done", month: targetMonth, processed, errors, durationMs }, "Finished monthly behavior snapshots");

  return {
    month: targetMonth,
    usersProcessed: processed,
    errors,
    ok: processed,
    failed: errors,
    durationMs,
  };
}
