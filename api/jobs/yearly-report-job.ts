/**
 * The yearly report on WhatsApp (decision 0079): a person on a paid plan with WhatsApp reports, on the anniversary of
 * their first paid month, gets what the year held — how many records, what was spent, the largest category — in the
 * approved utility template; the full year is the app's «السنة». Hourly, inside the same Cairo hours as the monthly
 * report, due for three days after the anniversary, once per year (the outbox row is the proof), at most
 * `whatsapp_report_max_per_run` a run, off with `whatsapp_yearly_report_enabled`.
 */
import { and, eq, gte, inArray, isNull, min } from "drizzle-orm";
import { PLAN_IDS, isPlanFeatureEnabled } from "../../contracts/plan-features";
import { localUsers, proSubscriptions, storePurchases, users, whatsappContacts, whatsappMessages } from "../../db/schema";
import { createLogger } from "../lib/log";
import { getSystemSettings } from "../lib/settings-cache";
import { enqueueMessage } from "../lib/whatsapp/outbox";
import { YEARLY_REPORT_TEMPLATE, yearlyReportMessage } from "../lib/whatsapp/templates";
import { getDb } from "../queries/connection";
import { getFinanceBreakdown, getFinanceSummary } from "../services/finance-semantic-layer";
import { displayFinanceCategory } from "../services/finance-semantic-layer/category-matcher";
import { cairoHour, formatPounds } from "./monthly-report-job";

const log = createLogger("yearly-report");
const DAY_MS = 86_400_000;

/** The latest anniversary of `since` that is at most `withinDays` before `now`, or null. */
export function recentAnniversary(since: Date, now: Date, withinDays = 3): Date | null {
  for (let years = 1; years < 50; years += 1) {
    const anniversary = new Date(since);
    anniversary.setUTCFullYear(since.getUTCFullYear() + years);
    const age = now.getTime() - anniversary.getTime();
    if (age < 0) return null;
    if (age < withinDays * DAY_MS) return anniversary;
  }
  return null;
}

async function firstPaidMonth(owner: { id: number; type: string }): Promise<Date | null> {
  const db = getDb();
  const [web] = await db
    .select({ at: min(proSubscriptions.startDate) })
    .from(proSubscriptions)
    .where(and(eq(proSubscriptions.userId, owner.id), eq(proSubscriptions.userType, owner.type)));
  const [store] = await db
    .select({ at: min(storePurchases.createdAt) })
    .from(storePurchases)
    .where(and(eq(storePurchases.userId, owner.id), eq(storePurchases.userType, owner.type)));
  const dates = [web?.at, store?.at].filter((value): value is Date => value instanceof Date);
  return dates.length ? new Date(Math.min(...dates.map((date) => date.getTime()))) : null;
}

export async function runYearlyReportJob(now = new Date()): Promise<{ due: number; queued: number; failed: number }> {
  const run = { due: 0, queued: 0, failed: 0 };
  const settings = await getSystemSettings();
  if (settings.whatsapp_reports_enabled === "false" || settings.whatsapp_yearly_report_enabled === "false") return run;
  const hour = Math.min(Math.max(Number.parseInt(settings.whatsapp_report_hour || "10", 10) || 10, 0), 23);
  const hourNow = cairoHour(now);
  if (hourNow < hour || hourNow > 21) return run;
  const cap = Math.max(1, Number.parseInt(settings.whatsapp_report_max_per_run || "200", 10) || 200);
  const paidPlans = PLAN_IDS.filter((plan) => plan !== "free" && isPlanFeatureEnabled(settings, plan, "whatsapp_report"));
  if (!paidPlans.length) return run;

  const db = getDb();
  const consented = await db
    .select({ userId: whatsappContacts.userId, userType: whatsappContacts.userType, waNumber: whatsappContacts.waNumber })
    .from(whatsappContacts)
    .where(and(eq(whatsappContacts.reportsConsent, true), isNull(whatsappContacts.optedOutAt)));
  for (const contact of consented) {
    if (run.queued >= cap) break;
    try {
      const owner = { id: contact.userId, type: contact.userType };
      const table = owner.type === "local" ? localUsers : users;
      const [account] = await db
        .select({ plan: table.plan, ...(owner.type === "local" ? { phone: localUsers.phone } : {}) })
        .from(table)
        .where(and(eq(table.id, owner.id), inArray(table.plan, paidPlans)))
        .limit(1);
      if (!account) continue;
      const since = await firstPaidMonth(owner);
      const anniversary = since ? recentAnniversary(since, now) : null;
      if (!anniversary) continue;
      run.due += 1;
      const [sent] = await db
        .select({ id: whatsappMessages.id })
        .from(whatsappMessages)
        .where(
          and(
            eq(whatsappMessages.userId, owner.id),
            eq(whatsappMessages.userType, owner.type),
            eq(whatsappMessages.templateName, YEARLY_REPORT_TEMPLATE.name),
            gte(whatsappMessages.createdAt, anniversary),
          ),
        )
        .limit(1);
      if (sent) continue;
      const to = contact.waNumber ?? (account as { phone?: string | null }).phone ?? null;
      if (!to) continue;
      const ctx = { userId: owner.id, userType: owner.type };
      const input = { period: "custom" as const, startDate: new Date(anniversary.getTime() - 365 * DAY_MS), endDate: new Date(anniversary.getTime() - DAY_MS) };
      const [summary, breakdown] = await Promise.all([getFinanceSummary(ctx, input), getFinanceBreakdown(ctx, { ...input, limit: 1 })]);
      const top = breakdown.items[0];
      const outcome = await enqueueMessage({
        owner: { userId: owner.id, userType: owner.type as "local" | "oauth" },
        to,
        purpose: "report",
        message: yearlyReportMessage(summary.transactionCount.toLocaleString("en-US"), formatPounds(summary.totalExpense), top ? displayFinanceCategory(top.name) : "مفيش مصاريف"),
      });
      if (outcome.enqueued) run.queued += 1;
    } catch (error) {
      run.failed += 1;
      log.error({ err: error, event: "yearly_report.failed", userId: contact.userId }, "A yearly report failed");
    }
  }
  if (run.due || run.failed) log.info({ event: "yearly_report.run", ...run }, "Yearly reports queued");
  return run;
}
