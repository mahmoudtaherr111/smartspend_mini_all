import { db } from "../queries/connection";
import { sql } from "drizzle-orm";
import { refreshMonthlyInferences } from "../profile-router";
import { businessMonthKeyRange, previousBusinessMonth, shiftMonthKey } from "../lib/app-time";

export interface MonthlyBehaviorJobResult {
  month: string;
  usersProcessed: number;
  errors: number;
  durationMs: number;
}

/**
 * On the 1st of a month, what each person's last closed month says about how they spend: the calendar month that ended,
 * or the last whole one from payday to payday. `month` asks for one month of everybody instead.
 */
export async function runMonthlyBehaviorJob(options: {
  month?: string;
} = {}): Promise<MonthlyBehaviorJobResult> {
  const startTime = performance.now();

  const targetMonth = options.month ?? previousBusinessMonth();

  console.log(
    `[MonthlyBehaviorJob] Generating monthly behavior snapshots for month: ${targetMonth}...`,
  );

  // Whoever recorded something in that month or the one before it (a payday month starts there), or has a profile.
  const from = businessMonthKeyRange(shiftMonthKey(targetMonth, -1)).start;
  const until = businessMonthKeyRange(targetMonth).endExclusive;
  const [activeUsers] = (await db.execute(sql`
    SELECT DISTINCT user_id, user_type
    FROM (
      SELECT user_id, user_type FROM expenses WHERE date >= ${from} AND date < ${until}
      UNION
      SELECT user_id, user_type FROM user_profiles
    ) AS candidates
  `)) as unknown as [[{ user_id: number; user_type: string }]];

  const users = (activeUsers as unknown as Array<{ user_id: number; user_type: string }>) || [];
  let processed = 0;
  let errors = 0;

  for (const u of users) {
    try {
      await refreshMonthlyInferences(Number(u.user_id), u.user_type, options.month);
      processed++;
    } catch (err: any) {
      errors++;
      console.warn(
        `[MonthlyBehaviorJob] Failed to generate snapshot for ${u.user_type}:${u.user_id}:`,
        err.message || err,
      );
    }
  }

  const durationMs = Math.round(performance.now() - startTime);
  console.log(
    `[MonthlyBehaviorJob] Finished for ${targetMonth}: ${processed} snapshots generated, ${errors} errors in ${durationMs}ms.`,
  );

  return {
    month: targetMonth,
    usersProcessed: processed,
    errors,
    durationMs,
  };
}
