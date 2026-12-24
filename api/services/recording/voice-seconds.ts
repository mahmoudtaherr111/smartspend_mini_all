import { and, eq, sql } from "drizzle-orm";
import { voiceUsage } from "../../../db/schema";
import { db } from "../../queries/connection";
import { voiceMonth } from "../entitlements/voice";

/** Seconds of voice recordings turned into text in the current Cairo calendar month. */
export async function getVoiceSecondsThisMonth(userId: number, userType: string): Promise<number> {
  const [row] = await db
    .select({ total: sql<number>`COALESCE(SUM(${voiceUsage.durationSeconds}), 0)` })
    .from(voiceUsage)
    .where(and(eq(voiceUsage.userId, userId), eq(voiceUsage.userType, userType), eq(voiceUsage.month, voiceMonth())));
  return Number(row?.total ?? 0);
}
