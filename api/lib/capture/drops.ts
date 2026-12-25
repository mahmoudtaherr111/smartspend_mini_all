/**
 * How many messages of each bank capture dropped before keeping anything of them, by Cairo day and reason. A dropped
 * message leaves no row, so without this count a bank whose payments look like one-time codes would show as silence.
 */
import { gte, sql } from "drizzle-orm";
import { captureDropDays } from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { businessDateKey } from "../app-time";
import { createLogger } from "../log";

const log = createLogger("capture-drops");
/** A sender the catalog does not know: its name is not kept. */
const UNKNOWN = "";

/** Counts one dropped message. The answer to the phone never waits on a failed count. */
export async function countCaptureDrop(sourceSlug: string | null, reason: "otp", now = new Date()): Promise<void> {
  try {
    await getDb().insert(captureDropDays).values({ day: businessDateKey(now), sourceSlug: sourceSlug ?? UNKNOWN, reason, drops: 1 })
      .onDuplicateKeyUpdate({ set: { drops: sql`${captureDropDays.drops} + 1` } });
  } catch (err) {
    log.warn({ err, event: "capture.drop_count_failed" }, "Counting a dropped message failed");
  }
}

/** The dropped messages since a moment, per bank, most first. */
export async function captureDropsSince(since: Date): Promise<Array<{ sourceSlug: string | null; reason: string; drops: number }>> {
  const rows = await getDb()
    .select({ sourceSlug: captureDropDays.sourceSlug, reason: captureDropDays.reason, drops: sql<number>`SUM(${captureDropDays.drops})` })
    .from(captureDropDays)
    .where(gte(captureDropDays.day, businessDateKey(since)))
    .groupBy(captureDropDays.sourceSlug, captureDropDays.reason);
  return rows.map((row) => ({ sourceSlug: row.sourceSlug || null, reason: row.reason, drops: Number(row.drops) })).sort((a, b) => b.drops - a.drops);
}
