/**
 * The monthly report on WhatsApp, sent when each person's own financial month closes (decision 0079): a month that
 * starts on the 1st is reported on the 1st, one that starts on payday (the 10th, the 25th…) on that day, at the
 * console's hour in Cairo. The message carries the closed month's figures from the ledger (what was spent and the
 * largest category) in the approved utility template; the written analysis is made only when the person opens it in
 * the app, so nobody pays for a report no one reads.
 *
 * The job runs every hour. A person is due when their month closed in the last three days (or later inside the same
 * cycle if they consented before it closed and a cap delayed delivery), they agreed to reports, their plan has
 * `whatsapp_report`, and no report reached them since it closed (the outbox row is the proof, so a rerun or a second
 * replica sends nothing twice). `whatsapp_report_max_per_run` bounds each hourly batch, and `whatsapp_report_daily_limit`
 * (when set) caps total monthly reports queued per Cairo day.
 */
import { and, asc, count, desc, eq, gt, gte, inArray, isNull, sql } from "drizzle-orm";
import { PLAN_IDS, isPlanFeatureEnabled } from "../../contracts/plan-features";
import { localUsers, monthlyReports, userProfiles, users, whatsappContacts, whatsappMessages } from "../../db/schema";
import { businessMonthRange, previousBusinessMonth, startOfBusinessDay } from "../lib/app-time";
import { createLogger } from "../lib/log";
import { getSystemSettings } from "../lib/settings-cache";
import { enqueueMessage } from "../lib/whatsapp/outbox";
import { MONTHLY_REPORT_TEMPLATE, monthlyReportMessage } from "../lib/whatsapp/templates";
import { getDb } from "../queries/connection";
import { getFinanceBreakdown, getFinanceSummary, getProfileSnapshot, resolveFinancePeriod } from "../services/finance-semantic-layer";
import { displayFinanceCategory } from "../services/finance-semantic-layer/category-matcher";
import { getSmartProfile } from "../services/user-profile-service";

const log = createLogger("monthly-report");

const ARABIC_MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];
const DAY_MS = 86_400_000;

/** People turn the report off in Settings (`preferences.whatsappReportsEnabled`); anything else leaves it on. */
export function wantsWhatsappReport(preferences: Record<string, unknown> | null | undefined): boolean {
  return preferences?.whatsappReportsEnabled !== false;
}

/** The Cairo month that ended before `now` (a month that starts on the 1st). */
export function reportMonthFor(now = new Date()): string {
  return previousBusinessMonth(now);
}

/** The hour of a Cairo day an instant falls in. */
export function cairoHour(now: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { hour: "2-digit", hour12: false, timeZone: "Africa/Cairo" }).format(now)) % 24;
}

function dayLabel(date: Date): { day: number; month: number; year: number } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return { day: get("day"), month: get("month"), year: get("year") };
}

/** "نوفمبر 2026" for a calendar month, "25 نوفمبر – 24 ديسمبر" for one that starts on payday. */
export function cycleLabel(start: Date, end: Date, salaryDay: number): string {
  const a = dayLabel(start);
  const b = dayLabel(end);
  if (salaryDay <= 1) return `${ARABIC_MONTHS[a.month - 1]} ${a.year}`;
  return `${a.day} ${ARABIC_MONTHS[a.month - 1]} – ${b.day} ${ARABIC_MONTHS[b.month - 1]}`;
}

export function formatPounds(value: number): string {
  return `${Math.round(value).toLocaleString("en-US")} ج.م`;
}

/**
 * Whether a person's month closed in the last `withinDays` days, and the month that closed: the current financial
 * month started at most that long ago (resolved with the person's payday the way every other figure is).
 */
export function closedCycle(now: Date, salaryDay: number | undefined, withinDays = 3) {
  const current = resolveFinancePeriod({ period: "salary_cycle" }, { salaryDay, referenceDate: now });
  const since = Math.floor((now.getTime() - current.startDate.getTime()) / DAY_MS);
  if (since < 0 || since >= withinDays) return null;
  const closed = resolveFinancePeriod({ period: "previous_month" }, { salaryDay, referenceDate: now });
  return { closedAt: current.startDate, period: closed };
}

interface Candidate {
  id: number;
  type: "oauth" | "local";
  plan: string;
  phone: string | null;
  phoneVerifiedAt: Date | null;
  waNumber: string | null;
  contactCreatedAt: Date | null;
}

export const CANDIDATE_BATCH_SIZE = 1_000;

/**
 * Yields eligible candidates in bounded pages of `batchSize` contacts and chunked `inArray` account lookups so callers
 * never send an unbounded `IN (...)` list and stop querying as soon as `cap` reports are queued. Excludes calendar-month
 * accounts already reported since the current month started, keeping idle runs fast.
 */
async function* candidateBatches(
  reportPlans: string[],
  now: Date,
  batchSize = CANDIDATE_BATCH_SIZE,
): AsyncGenerator<Candidate[]> {
  if (!reportPlans.length) return;
  const db = getDb();
  const monthStart = businessMonthRange(now).start;
  const size = Math.max(1, batchSize);
  let afterId = 0;

  for (;;) {
    // Only people who agreed to reports, did not opt out, and (for default calendar-month cycles) have not already
    // received a report in the current Cairo month. Custom payday accounts are checked per exact cycle.closedAt below.
    const consented = await db
      .select({
        id: whatsappContacts.id,
        userId: whatsappContacts.userId,
        userType: whatsappContacts.userType,
        waNumber: whatsappContacts.waNumber,
        contactCreatedAt: whatsappContacts.createdAt,
      })
      .from(whatsappContacts)
      .where(
        and(
          gt(whatsappContacts.id, afterId),
          eq(whatsappContacts.reportsConsent, true),
          isNull(whatsappContacts.optedOutAt),
          sql`NOT EXISTS (
            SELECT 1 FROM ${whatsappMessages} wm
            WHERE wm.user_id = ${whatsappContacts.userId}
              AND wm.user_type = ${whatsappContacts.userType}
              AND wm.purpose = 'report'
              AND wm.template_name = ${MONTHLY_REPORT_TEMPLATE.name}
              AND wm.created_at >= ${monthStart}
              AND NOT EXISTS (
                SELECT 1 FROM ${userProfiles} up
                WHERE up.user_id = ${whatsappContacts.userId}
                  AND up.user_type = ${whatsappContacts.userType}
                  AND (
                    (JSON_TYPE(JSON_EXTRACT(up.financial_info, '$.salaryDay')) IN ('INTEGER', 'DOUBLE')
                      AND CAST(JSON_EXTRACT(up.financial_info, '$.salaryDay') AS UNSIGNED) > 1)
                    OR (JSON_TYPE(JSON_EXTRACT(up.preferences, '$.salaryDay')) IN ('INTEGER', 'DOUBLE')
                      AND CAST(JSON_EXTRACT(up.preferences, '$.salaryDay') AS UNSIGNED) > 1)
                  )
              )
          )`,
        ),
      )
      .orderBy(asc(whatsappContacts.id))
      .limit(size);

    if (!consented.length) break;

    const meta = new Map(consented.map((row) => [`${row.userType}:${row.userId}`, row]));
    const localIds = consented.filter((row) => row.userType === "local").map((row) => row.userId);
    const oauthIds = consented.filter((row) => row.userType === "oauth").map((row) => row.userId);

    for (let i = 0; i < Math.max(localIds.length, oauthIds.length); i += size) {
      const localChunk = localIds.slice(i, i + size);
      const oauthChunk = oauthIds.slice(i, i + size);
      const [localRows, oauthRows] = await Promise.all([
        localChunk.length
          ? db
              .select({ id: localUsers.id, plan: localUsers.plan, phone: localUsers.phone, phoneVerifiedAt: localUsers.phoneVerifiedAt })
              .from(localUsers)
              .where(and(inArray(localUsers.id, localChunk), inArray(localUsers.plan, reportPlans)))
          : Promise.resolve([]),
        oauthChunk.length
          ? db
              .select({ id: users.id, plan: users.plan })
              .from(users)
              .where(and(inArray(users.id, oauthChunk), inArray(users.plan, reportPlans)))
          : Promise.resolve([]),
      ]);
      const batch: Candidate[] = [
        ...localRows.map((row) => {
          const m = meta.get(`local:${row.id}`);
          return {
            id: row.id,
            type: "local" as const,
            plan: String(row.plan),
            phone: row.phone ?? null,
            phoneVerifiedAt: row.phoneVerifiedAt ?? null,
            waNumber: m?.waNumber ?? null,
            contactCreatedAt: m?.contactCreatedAt ?? null,
          };
        }),
        ...oauthRows.map((row) => {
          const m = meta.get(`oauth:${row.id}`);
          return {
            id: row.id,
            type: "oauth" as const,
            plan: String(row.plan),
            phone: null,
            phoneVerifiedAt: null,
            waNumber: m?.waNumber ?? null,
            contactCreatedAt: m?.contactCreatedAt ?? null,
          };
        }),
      ];
      if (batch.length > 0) yield batch;
    }

    const lastId = consented[consented.length - 1]?.id;
    if (consented.length < size || typeof lastId !== "number") break;
    afterId = lastId;
  }
}

/** How many monthly report messages have already been queued today (Cairo day). */
async function sentReportsToday(now: Date): Promise<number> {
  const dayStart = startOfBusinessDay(now);
  const [row] = await getDb()
    .select({ total: count() })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.purpose, "report"),
        eq(whatsappMessages.templateName, MONTHLY_REPORT_TEMPLATE.name),
        gte(whatsappMessages.createdAt, dayStart),
      ),
    );
  return Number(row?.total ?? 0);
}

/** Whether a monthly report already went to this person since `since` (queued, sent or delivered). */
async function alreadyReported(candidate: Candidate, since: Date): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: whatsappMessages.id })
    .from(whatsappMessages)
    .where(
      and(
        eq(whatsappMessages.userId, candidate.id),
        eq(whatsappMessages.userType, candidate.type),
        eq(whatsappMessages.purpose, "report"),
        eq(whatsappMessages.templateName, MONTHLY_REPORT_TEMPLATE.name),
        gte(whatsappMessages.createdAt, since),
      ),
    )
    .orderBy(desc(whatsappMessages.createdAt))
    .limit(1);
  return Boolean(row);
}

/** One row per person and month: a later run updates it instead of adding another. */
async function keepReportRow(row: typeof monthlyReports.$inferInsert): Promise<void> {
  const db = getDb();
  const [existing] = await db
    .select({ id: monthlyReports.id })
    .from(monthlyReports)
    .where(and(eq(monthlyReports.userId, row.userId), eq(monthlyReports.userType, row.userType), eq(monthlyReports.month, row.month)))
    .limit(1);
  if (existing) await db.update(monthlyReports).set(row).where(eq(monthlyReports.id, existing.id));
  else await db.insert(monthlyReports).values(row);
}

export interface MonthlyReportRun {
  due: number;
  queued: number;
  skipped: number;
  failed: number;
}

export async function runMonthlyReportJob(
  now = new Date(),
  options: { candidateBatchSize?: number } = {},
): Promise<MonthlyReportRun> {
  const run: MonthlyReportRun = { due: 0, queued: 0, skipped: 0, failed: 0 };
  const settings = await getSystemSettings();
  if (settings.whatsapp_reports_enabled === "false") return run;
  const hour = Math.min(Math.max(Number.parseInt(settings.whatsapp_report_hour || "10", 10) || 10, 0), 23);
  const hourNow = cairoHour(now);
  // From the console's hour to nine in the evening; nobody is woken by a report.
  if (hourNow < hour || hourNow > 21) return run;
  const perRunCap = Math.max(1, Number.parseInt(settings.whatsapp_report_max_per_run || "200", 10) || 200);
  const dailyLimitRaw = Number.parseInt(settings.whatsapp_report_daily_limit || "", 10);
  let cap = perRunCap;
  if (Number.isFinite(dailyLimitRaw) && dailyLimitRaw > 0) {
    const remainingDaily = dailyLimitRaw - (await sentReportsToday(now));
    if (remainingDaily <= 0) return run;
    cap = Math.min(perRunCap, remainingDaily);
  }
  const reportPlans = PLAN_IDS.filter((plan) => isPlanFeatureEnabled(settings, plan, "whatsapp_report"));

  for await (const batch of candidateBatches(reportPlans, now, options.candidateBatchSize)) {
    for (const candidate of batch) {
      if (run.queued >= cap) break;
      try {
        const ctx = { userId: candidate.id, userType: candidate.type };
        const profile = await getProfileSnapshot(ctx).catch(() => null);
        const salaryDay = profile?.salaryDay ?? undefined;
        // Anyone whose WhatsApp contact existed before their cycle closed stays due until sent, even if a cap delayed delivery past day 3.
        const broadCycle = closedCycle(now, salaryDay, 28);
        const cycle =
          broadCycle && candidate.contactCreatedAt && candidate.contactCreatedAt.getTime() <= broadCycle.closedAt.getTime()
            ? broadCycle
            : closedCycle(now, salaryDay, 3);
        if (!cycle) continue;
        run.due += 1;
        if (await alreadyReported(candidate, cycle.closedAt)) {
          run.skipped += 1;
          continue;
        }
        const smart = await getSmartProfile(candidate.id, candidate.type).catch(() => null);
        if (smart && !wantsWhatsappReport(smart.preferences as Record<string, unknown> | undefined)) {
          run.skipped += 1;
          continue;
        }
        // Send only to a linked WhatsApp number or a proved phone number, never an unproved sign-up or profile number.
        const to = candidate.waNumber ?? (candidate.phoneVerifiedAt ? candidate.phone : null);
        if (!to) {
          run.skipped += 1;
          continue;
        }
        const financeCtx = { ...ctx, salaryDay: profile?.salaryDay };
        const input = { period: "custom" as const, startDate: cycle.period.startDate, endDate: cycle.period.endDate };
        const [summary, breakdown] = await Promise.all([getFinanceSummary(financeCtx, input), getFinanceBreakdown(financeCtx, { ...input, limit: 3 })]);
        const top = breakdown.items[0];
        const label = cycleLabel(cycle.period.startDate, cycle.period.endDate, cycle.period.salaryDay);
        const monthKey = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo", year: "numeric", month: "2-digit" }).format(cycle.period.startDate);
        // The closed month's figures, kept for the app and the call (no written analysis: that is made on opening).
        const row = {
          userId: candidate.id,
          userType: candidate.type,
          month: monthKey,
          totalAmount: summary.totalExpense.toFixed(2),
          totalIncome: summary.totalIncome.toFixed(2),
          categoryBreakdown: breakdown.items.map((item) => ({ category: item.name, amount: item.amount })),
          topCategories: breakdown.items.map((item) => ({ category: item.name, amount: item.amount })),
          dailyAverage: summary.dailyAverageExpense.toFixed(2),
          highestDay: null,
          insights: JSON.stringify({ source: "monthly_report_delivery", period: label, salaryDay: cycle.period.salaryDay }),
        };
        await keepReportRow(row).catch((error: unknown) =>
          log.warn({ err: error, event: "monthly_report.row_failed", userId: candidate.id }, "The report row was not kept"),
        );
        const outcome = await enqueueMessage({
          owner: { userId: candidate.id, userType: candidate.type },
          to,
          purpose: "report",
          message: monthlyReportMessage(label, formatPounds(summary.totalExpense), top ? displayFinanceCategory(top.name) : "مفيش مصاريف"),
        });
        if (outcome.enqueued) run.queued += 1;
        else {
          run.skipped += 1;
          log.warn({ event: "monthly_report.enqueue_refused", userId: candidate.id, error: outcome.error }, "A monthly report was not queued");
        }
      } catch (error) {
        run.failed += 1;
        log.error({ err: error, event: "monthly_report.failed", userId: candidate.id }, "A monthly report failed");
      }
    }
    if (run.queued >= cap) break;
  }
  if (run.due || run.failed) log.info({ event: "monthly_report.run", ...run }, "Monthly reports queued");
  return run;
}
