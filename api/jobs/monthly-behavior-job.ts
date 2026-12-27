import { and, asc, gt, gte, or, sql } from "drizzle-orm";
import { expenseDailyRollups, localUsers, users } from "../../db/schema";
import { db } from "../queries/connection";
import { createLogger } from "../lib/log";
import { stateDel, stateGet, stateSet } from "../lib/redis-client";
import { refreshMonthlyInferences } from "../profile-router";
import { businessMonthKeyRange, previousBusinessMonth, shiftMonthKey } from "../lib/app-time";
import { schedulerIsStopping } from "../services/scheduler-lock";

const log = createLogger("monthly-behavior-job");
const PAGE = 500;
const CURSOR_TTL_SECONDS = 48 * 3600;

interface BehaviorCursor {
  userType: "oauth" | "local";
  lastId: number;
}

export interface MonthlyBehaviorJobResult {
  month: string;
  usersProcessed: number;
  errors: number;
  ok: number;
  failed: number;
  interrupted: boolean;
  durationMs: number;
}

function cursorKeyFor(month: string): string {
  return `job:monthly-behavior:cursor:${month}`;
}

async function readCursor(month: string): Promise<BehaviorCursor | null> {
  const raw = await stateGet(cursorKeyFor(month));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<BehaviorCursor>;
    if ((parsed.userType === "oauth" || parsed.userType === "local") && typeof parsed.lastId === "number" && parsed.lastId >= 0) {
      return { userType: parsed.userType, lastId: parsed.lastId };
    }
  } catch {
    // Ignore malformed cursor state and start from the beginning.
  }
  return null;
}

/**
 * On the 1st of a month, refreshes what each active account's last closed month says about how they spend: the
 * calendar month that ended, or the last whole one from payday to payday. Lists candidates in pages from account
 * activity timestamps (`last_streak_at`) and `expense_daily_rollups` (covering automatic capture and chat entries that
 * do not bump streaks) without scanning `expenses`, and persists a resumable cursor across restarts.
 */
export async function runMonthlyBehaviorJob(options: {
  month?: string;
  isStopping?: () => boolean;
  ignoreCursor?: boolean;
} = {}): Promise<MonthlyBehaviorJobResult> {
  const startTime = performance.now();
  const targetMonth = options.month ?? previousBusinessMonth();
  const prevMonth = shiftMonthKey(targetMonth, -1);
  const from = businessMonthKeyRange(prevMonth).start;
  const fromDay = `${prevMonth}-01`;
  const isStopping = options.isStopping ?? schedulerIsStopping;
  const savedCursor = options.ignoreCursor ? null : await readCursor(targetMonth);

  log.info({ event: "monthly_behavior.start", month: targetMonth, resumedFrom: savedCursor ?? undefined }, "Generating monthly behavior snapshots");

  let processed = 0;
  let errors = 0;
  let interrupted = false;

  const tables = [
    ["oauth", users],
    ["local", localUsers],
  ] as const;

  for (const [userType, table] of tables) {
    if (savedCursor && savedCursor.userType === "local" && userType === "oauth") continue;
    let lastId = savedCursor && savedCursor.userType === userType ? savedCursor.lastId : 0;

    for (;;) {
      if (isStopping()) {
        interrupted = true;
        if (!options.ignoreCursor) {
          await stateSet(cursorKeyFor(targetMonth), CURSOR_TTL_SECONDS, JSON.stringify({ userType, lastId }));
        }
        break;
      }

      const batch = await db
        .select({ id: table.id })
        .from(table)
        .where(
          and(
            gt(table.id, lastId),
            or(
              gte(table.lastStreakAt, from),
              sql`EXISTS (
                SELECT 1 FROM ${expenseDailyRollups} r
                WHERE r.user_id = ${table.id}
                  AND r.user_type = ${userType}
                  AND r.business_id = 0
                  AND r.day >= ${fromDay}
                  AND r.txn_count > 0
              )`,
            ),
          ),
        )
        .orderBy(asc(table.id))
        .limit(PAGE);
      if (batch.length === 0) break;

      for (const account of batch) {
        if (isStopping()) {
          interrupted = true;
          if (!options.ignoreCursor) {
            await stateSet(cursorKeyFor(targetMonth), CURSOR_TTL_SECONDS, JSON.stringify({ userType, lastId }));
          }
          break;
        }
        try {
          await refreshMonthlyInferences(account.id, userType, options.month);
          processed++;
        } catch (err) {
          errors++;
          log.warn({ event: "monthly_behavior.user_failed", userType, userId: account.id, err }, "Failed to generate monthly behavior snapshot");
        }
        lastId = account.id;
      }

      if (interrupted) break;
      if (!options.ignoreCursor) {
        await stateSet(cursorKeyFor(targetMonth), CURSOR_TTL_SECONDS, JSON.stringify({ userType, lastId }));
      }
      if (batch.length < PAGE) break;
    }

    if (interrupted) break;
  }

  if (!interrupted && !options.ignoreCursor) {
    await stateDel(cursorKeyFor(targetMonth));
  }

  const durationMs = Math.round(performance.now() - startTime);
  log.info({ event: "monthly_behavior.done", month: targetMonth, processed, errors, interrupted, durationMs }, "Finished monthly behavior snapshots");

  return {
    month: targetMonth,
    usersProcessed: processed,
    errors,
    ok: processed,
    failed: errors,
    interrupted,
    durationMs,
  };
}
