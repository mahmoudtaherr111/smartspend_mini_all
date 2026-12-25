/**
 * Meta charges for messages, so the platform may set the most it pays for in one Cairo month
 * (`whatsapp_monthly_billed_ceiling`, 0 for none). The count is of the messages Meta's status webhooks called billable.
 * At the ceiling the assistant stops (whoever writes is told so once a day) and admin broadcasts wait, for two days at
 * most; codes, reports and reminders still go. The admins are told at 80% and at the ceiling (`services/admin-alerts.ts`).
 */
import { and, count, eq, gte, lt } from "drizzle-orm";
import { whatsappMessages } from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { businessMonthRange } from "../app-time";

export async function billedThisMonth(now = new Date()): Promise<number> {
  const month = businessMonthRange(now);
  const [row] = await getDb()
    .select({ billed: count() })
    .from(whatsappMessages)
    .where(and(eq(whatsappMessages.billable, true), gte(whatsappMessages.sentAt, month.start), lt(whatsappMessages.sentAt, month.endExclusive)));
  return Number(row?.billed ?? 0);
}

export const monthlyCeiling = (settings: Record<string, string>): number =>
  Math.max(0, Number.parseInt(settings.whatsapp_monthly_billed_ceiling || "0", 10) || 0);

export async function ceilingReached(settings: Record<string, string>, now = new Date()): Promise<boolean> {
  const ceiling = monthlyCeiling(settings);
  return ceiling > 0 && (await billedThisMonth(now)) >= ceiling;
}
