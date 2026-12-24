import { db } from "../queries/connection";
import { proSubscriptions, storePurchases } from "../../db/schema";
import { and, asc, eq, lte, or, inArray, gt } from "drizzle-orm";
import { endStorePurchase, PAYING_STATES, refreshStorePurchase, setPlanFromPayments } from "../lib/store-billing";
import { createLogger } from "../lib/log";

const log = createLogger("subscription-expiry");
const DAY_MS = 24 * 60 * 60 * 1000;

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
export async function runRenewalReminders(now = new Date()): Promise<number> {
  const ending = await db
    .select({
      userId: proSubscriptions.userId,
      userType: proSubscriptions.userType,
      plan: proSubscriptions.plan,
      endDate: proSubscriptions.endDate,
    })
    .from(proSubscriptions)
    .where(
      and(
        or(eq(proSubscriptions.status, "active"), eq(proSubscriptions.status, "cancelled")),
        gt(proSubscriptions.endDate, now),
        lte(proSubscriptions.endDate, new Date(now.getTime() + 3 * DAY_MS)),
      ),
    )
    .limit(1000);

  const { triggerEventNotification } = await import("../notification-engine");
  let sent = 0;
  for (const sub of ending) {
    const days = renewalReminderDue(sub.endDate, now);
    if (!days) continue;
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
      );
      sent += 1;
    } catch (err) {
      log.warn({ userId: sub.userId, userType: sub.userType, err }, "renewal_reminder_failed");
    }
  }
  return sent;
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
): Promise<{ expiredCount: number }> {
  const now = options.now ?? new Date();
  const webExpired = await endWebSubscriptions(now);
  const storeExpired = await endStoreSubscriptions(now, options);
  log.info({ webExpired, storeExpired }, "Subscription expiry job finished");
  return { expiredCount: webExpired + storeExpired };
}

/** Paymob subscriptions and admin grants: their own end date is the end. */
async function endWebSubscriptions(now: Date): Promise<number> {
  let ended = 0;
  for (;;) {
    const due = await db
      .select({ id: proSubscriptions.id, userId: proSubscriptions.userId, userType: proSubscriptions.userType })
      .from(proSubscriptions)
      .where(and(inArray(proSubscriptions.status, ["active", "cancelled"]), lte(proSubscriptions.endDate, now)))
      .limit(BATCH);
    if (due.length === 0) return ended;
    await db
      .update(proSubscriptions)
      .set({ status: "expired" })
      .where(inArray(proSubscriptions.id, due.map((row) => row.id)));
    ended += due.length;
    const owners = new Map(due.map((row) => [`${row.userType}:${row.userId}`, row]));
    for (const { userId, userType } of owners.values()) {
      try {
        await setPlanFromPayments({ userId, userType: userType === "oauth" ? "oauth" : "local" }, now);
      } catch (err) {
        log.error({ userId, userType, err }, "Failed to process downgrade for user");
      }
    }
  }
}

async function endStoreSubscriptions(now: Date, options: { fetcher?: typeof fetch; trustedRootPem?: string }): Promise<number> {
  let ended = 0;
  let after = 0;
  for (;;) {
    const due = await db
      .select()
      .from(storePurchases)
      .where(
        and(inArray(storePurchases.status, [...PAYING_STATES]), lte(storePurchases.expiresAt, now), gt(storePurchases.id, after)),
      )
      .orderBy(asc(storePurchases.id))
      .limit(BATCH);
    if (due.length === 0) return ended;
    after = due[due.length - 1].id;
    for (let start = 0; start < due.length; start += STORE_CALLS) {
      const results = await Promise.all(
        due.slice(start, start + STORE_CALLS).map(async (purchase) => {
          try {
            await refreshStorePurchase(purchase, options);
          } catch (err) {
            log.warn({ event: "store_check.no_answer", purchaseId: purchase.id, store: purchase.store, err }, "A store did not answer about a subscription");
          }
          try {
            return await endStorePurchase(purchase.id, now);
          } catch (err) {
            log.error({ purchaseId: purchase.id, err }, "Failed to end a store subscription");
            return false;
          }
        }),
      );
      ended += results.filter(Boolean).length;
    }
  }
}
