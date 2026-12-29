import { db } from "../queries/connection";
import { notificationLogs, notificationTemplates, proSubscriptions, storePurchases } from "../../db/schema";
import { and, asc, eq, gte, inArray, lt, lte, or, gt, sql } from "drizzle-orm";
import { businessDayRange } from "../lib/app-time";
import { endStorePurchase, expireWebSubscriptionsForOwner, PAYING_STATES, refreshStorePurchase } from "../lib/store-billing";
import { createLogger } from "../lib/log";
import { schedulerIsStopping } from "../services/scheduler-lock";

const log = createLogger("subscription-expiry");
const DAY_MS = 24 * 60 * 60 * 1000;
const TIME_BUDGET_MS = 5 * 60_000;

/**
 * Which reminder a subscription ending at `endDate` is due today, for a job that runs once a
 * day: three days before, then the last day. Each window is one day wide, so each reminder
 * is sent once without anything being recorded.
 */
export function renewalReminderDue(endDate: Date, now: Date): 3 | 1 | null {
  const left = endDate.getTime() - now.getTime();
  if (left > 2 * DAY_MS && left <= 3 * DAY_MS) return 3;
  if (left > 0 && left <= DAY_MS) return 1;
  return null;
}

/** Tells users whose plan ends in three days, or tomorrow, so they can renew before it lapses. */
export async function runRenewalReminders(now = new Date()): Promise<{ sent: number; failed: number; remaining: number }> {
  const { triggerEventNotification } = await import("../notification-engine");
  const deadline = Date.now() + TIME_BUDGET_MS;
  const { start: dayStart, endExclusive: dayEnd } = businessDayRange(now);
  const templateRows = await db
    .select({ id: notificationTemplates.id })
    .from(notificationTemplates)
    .where(eq(notificationTemplates.eventType, "subscription_ending"));
  const templateIds = templateRows.map((row) => row.id);
  const dueFilter = and(
    or(eq(proSubscriptions.status, "active"), eq(proSubscriptions.status, "cancelled")),
    gt(proSubscriptions.endDate, now),
    lte(proSubscriptions.endDate, new Date(now.getTime() + 3 * DAY_MS)),
  );
  let sent = 0;
  let failed = 0;
  let after = 0;
  let stoppedEarly = false;
  const sentOwners = new Set<string>();

  for (;;) {
    if (schedulerIsStopping() || Date.now() >= deadline) {
      stoppedEarly = true;
      break;
    }
    const ending = await db
      .select({
        id: proSubscriptions.id,
        userId: proSubscriptions.userId,
        userType: proSubscriptions.userType,
        plan: proSubscriptions.plan,
        endDate: proSubscriptions.endDate,
      })
      .from(proSubscriptions)
      .where(and(dueFilter, gt(proSubscriptions.id, after)))
      .orderBy(asc(proSubscriptions.id))
      .limit(BATCH);
    if (ending.length === 0) break;
    after = ending[ending.length - 1].id;

    // Skip anyone who already received a subscription_ending notice on this Cairo business day (safe catch-up retry).
    const alreadySentToday = new Set<string>();
    if (templateIds.length > 0) {
      const localIds = [...new Set(ending.filter((s) => s.userType === "local").map((s) => s.userId))];
      const oauthIds = [...new Set(ending.filter((s) => s.userType === "oauth").map((s) => s.userId))];
      const logQueries = [];
      if (localIds.length > 0) {
        logQueries.push(
          db
            .select({ userId: notificationLogs.userId, userType: notificationLogs.userType })
            .from(notificationLogs)
            .where(
              and(
                inArray(notificationLogs.templateId, templateIds),
                eq(notificationLogs.userType, "local"),
                inArray(notificationLogs.userId, localIds),
                gte(notificationLogs.sentAt, dayStart),
                lt(notificationLogs.sentAt, dayEnd),
              ),
            ),
        );
      }
      if (oauthIds.length > 0) {
        logQueries.push(
          db
            .select({ userId: notificationLogs.userId, userType: notificationLogs.userType })
            .from(notificationLogs)
            .where(
              and(
                inArray(notificationLogs.templateId, templateIds),
                eq(notificationLogs.userType, "oauth"),
                inArray(notificationLogs.userId, oauthIds),
                gte(notificationLogs.sentAt, dayStart),
                lt(notificationLogs.sentAt, dayEnd),
              ),
            ),
        );
      }
      const existingLogs = (await Promise.all(logQueries)).flat();
      for (const row of existingLogs) {
        if (row.userId !== null && row.userType) alreadySentToday.add(`${row.userType}:${row.userId}`);
      }
    }

    for (const sub of ending) {
      const days = renewalReminderDue(sub.endDate, now);
      if (!days) continue;
      const ownerKey = `${sub.userType}:${sub.userId}`;
      if (alreadySentToday.has(ownerKey) || sentOwners.has(ownerKey)) continue;
      // A renewal already paid for runs past this one: nothing is ending.
      const [later] = await db
        .select({ id: proSubscriptions.id })
        .from(proSubscriptions)
        .where(
          and(
            eq(proSubscriptions.userId, sub.userId),
            eq(proSubscriptions.userType, sub.userType),
            eq(proSubscriptions.status, "active"),
            gt(proSubscriptions.endDate, sub.endDate),
          ),
        )
        .limit(1);
      if (later) continue;
      try {
        await triggerEventNotification(
          "subscription_ending",
          { id: sub.userId, type: sub.userType },
          {
            planName: sub.plan.startsWith("ultra") ? "Ultra" : "Pro",
            daysLeft: days === 1 ? "بكرة" : "بعد 3 أيام",
          },
          { sentAt: now },
        );
        sentOwners.add(ownerKey);
        sent += 1;
      } catch (err) {
        failed += 1;
        log.warn({ userId: sub.userId, userType: sub.userType, err }, "renewal_reminder_failed");
      }
    }
    if (ending.length < BATCH) break;
  }

  let remaining = 0;
  if (stoppedEarly) {
    const [row] = await db.select({ total: sql<number>`COUNT(*)` }).from(proSubscriptions).where(and(dueFilter, gt(proSubscriptions.id, after)));
    remaining = Number(row?.total ?? 0);
  }
  log.info({ event: "renewal_reminders.done", sent, failed, remaining }, "Renewal reminders finished");
  return { sent, failed, remaining };
}

/** How many subscriptions of each kind one run reads at a time, and how many stores it asks at once. */
const BATCH = 200;
const STORE_CALLS = 5;

/**
 * Ends subscriptions whose period is over. A store subscription renews at the store, so the store is asked first; while
 * it does not answer, the person keeps the plan for the margin in `grantsAccess`.
 */
export async function runSubscriptionExpiryJob(
  options: { now?: Date; fetcher?: typeof fetch; trustedRootPem?: string } = {},
): Promise<{ expiredCount: number; failed: number }> {
  const now = options.now ?? new Date();
  const web = await endWebSubscriptions(now);
  const store = await endStoreSubscriptions(now, options);
  const expiredCount = web.ended + store.ended;
  const failed = web.failed + store.failed;
  log.info({ event: "subscription_expiry.done", webExpired: web.ended, storeExpired: store.ended, failed }, "Subscription expiry job finished");
  return { expiredCount, failed };
}

/** Paymob subscriptions and admin grants: each owner's expiry and plan change run in one transaction. */
async function endWebSubscriptions(now: Date): Promise<{ ended: number; failed: number }> {
  let ended = 0;
  let failed = 0;
  let after = 0;
  const seenOwners = new Set<string>();
  for (;;) {
    if (schedulerIsStopping()) break;
    const due = await db
      .select({ id: proSubscriptions.id, userId: proSubscriptions.userId, userType: proSubscriptions.userType })
      .from(proSubscriptions)
      .where(and(inArray(proSubscriptions.status, ["active", "cancelled"]), lte(proSubscriptions.endDate, now), gt(proSubscriptions.id, after)))
      .orderBy(asc(proSubscriptions.id))
      .limit(BATCH);
    if (due.length === 0) break;
    after = due[due.length - 1].id;
    for (const row of due) {
      if (schedulerIsStopping()) break;
      const key = `${row.userType}:${row.userId}`;
      if (seenOwners.has(key)) continue;
      seenOwners.add(key);
      try {
        ended += await expireWebSubscriptionsForOwner({ userId: row.userId, userType: row.userType === "oauth" ? "oauth" : "local" }, now);
      } catch (err) {
        failed += 1;
        log.error({ userId: row.userId, userType: row.userType, err }, "Failed to process expiry for user");
      }
    }
    if (due.length < BATCH) break;
  }
  return { ended, failed };
}

async function endStoreSubscriptions(
  now: Date,
  options: { fetcher?: typeof fetch; trustedRootPem?: string },
): Promise<{ ended: number; failed: number }> {
  let ended = 0;
  let failed = 0;
  let after = 0;
  for (;;) {
    if (schedulerIsStopping()) break;
    const due = await db
      .select()
      .from(storePurchases)
      .where(
        and(inArray(storePurchases.status, [...PAYING_STATES]), lte(storePurchases.expiresAt, now), gt(storePurchases.id, after)),
      )
      .orderBy(asc(storePurchases.id))
      .limit(BATCH);
    if (due.length === 0) break;
    after = due[due.length - 1].id;
    for (let start = 0; start < due.length; start += STORE_CALLS) {
      if (schedulerIsStopping()) break;
      const results = await Promise.all(
        due.slice(start, start + STORE_CALLS).map(async (purchase) => {
          try {
            await refreshStorePurchase(purchase, options);
          } catch (err) {
            log.warn({ event: "store_check.no_answer", purchaseId: purchase.id, store: purchase.store, err }, "A store did not answer about a subscription");
          }
          try {
            return { ended: await endStorePurchase(purchase.id, now), failed: false };
          } catch (err) {
            log.error({ purchaseId: purchase.id, err }, "Failed to end a store subscription");
            return { ended: false, failed: true };
          }
        }),
      );
      ended += results.filter((r) => r.ended).length;
      failed += results.filter((r) => r.failed).length;
    }
    if (due.length < BATCH) break;
  }
  return { ended, failed };
}
