/**
 * The one writer of store subscriptions. Every purchase, renewal and refund goes through `applyStoreEvent`: a
 * transaction that records the event once, locks the purchase, and sets the person's plan from everything they pay
 * for. Replays, races and out-of-order deliveries therefore cannot grant, extend or remove anything twice.
 */
import { createHmac } from "node:crypto";
import { and, eq, gt, inArray, lte } from "drizzle-orm";
import { localUsers, proSubscriptions, storeAccounts, storeEvents, storePurchases, users } from "../../../db/schema";
import { db } from "../../queries/connection";
import { setPlan } from "../access-control";
import { env } from "../env";
import { createLogger } from "../log";
import {
  entitlementForStoreProduct,
  grantsAccess,
  PAYING_STATES,
  type EntitlementState,
  type StoreId,
} from "./entitlement";
import { isAllowedTestBuyer } from "./testers";

const log = createLogger("store-billing");

export type StoreOwner = { userId: number; userType: "local" | "oauth" };

export interface StoreEvent {
  store: StoreId;
  /** The purchase's stable key: Apple's original transaction id, or the hash of Google's purchase token. */
  purchaseKey: string;
  /** The key of the purchase this one replaces, when a subscription changed plan. */
  replacesPurchaseKey?: string | null;
  purchaseToken: string;
  productId: string;
  state: EntitlementState;
  expiresAt: Date | null;
  /** Unique per delivery: a replay of the same id changes nothing. */
  eventId: string;
  eventType: string;
  eventTime: Date;
  /**
   * When the payment this event takes back was made. Apple refunds one payment of a subscription, not the subscription;
   * null for every other event.
   */
  takenBackPaymentAt?: Date | null;
  /** Who is claiming it. Null for what a store says by itself. */
  owner: StoreOwner | null;
  /** The value the purchase was made with: it names the account of a purchase no phone has reported. */
  accountToken?: string | null;
  /** True when the store signed this purchase in its test or sandbox environment. */
  isTest?: boolean;
}

export type StoreEventResult =
  | { outcome: "applied" | "replayed" | "stale"; state: EntitlementState; plan: string | null }
  | { outcome: "unknown_purchase" }
  | { outcome: "owned_by_another_account" }
  | { outcome: "test_purchase_not_allowed" };

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** The plan a person has from everything they pay for now, the website's subscriptions included. */
async function planFromPayments(tx: Tx, owner: StoreOwner, now: Date): Promise<"free" | "pro" | "ultra"> {
  const web = await tx
    .select({ plan: proSubscriptions.plan })
    .from(proSubscriptions)
    .where(
      and(
        eq(proSubscriptions.userId, owner.userId),
        eq(proSubscriptions.userType, owner.userType),
        inArray(proSubscriptions.status, ["active", "cancelled"]),
        gt(proSubscriptions.endDate, now),
      ),
    );
  if (web.some((row) => row.plan.toLowerCase().includes("ultra"))) return "ultra";

  const store = await tx
    .select({
      storeProductId: storePurchases.storeProductId,
      status: storePurchases.status,
      expiresAt: storePurchases.expiresAt,
    })
    .from(storePurchases)
    .where(
      and(
        eq(storePurchases.userId, owner.userId),
        eq(storePurchases.userType, owner.userType),
        inArray(storePurchases.status, [...PAYING_STATES]),
      ),
    );
  const activeStore = store.filter((row) => grantsAccess(row.status as EntitlementState, row.expiresAt, now));
  if (activeStore.some((row) => entitlementForStoreProduct(row.storeProductId) === "ultra")) {
    return "ultra";
  }
  if (web.length > 0 || activeStore.length > 0) return "pro";
  return "free";
}

async function lockOwner(tx: Tx, owner: StoreOwner): Promise<void> {
  const table = owner.userType === "oauth" ? users : localUsers;
  await tx.select({ id: table.id }).from(table).where(eq(table.id, owner.userId)).for("update");
}

/** Sets the person's plan from everything they pay for now. */
export async function setPlanFromPayments(owner: StoreOwner, now = new Date()): Promise<"free" | "pro" | "ultra"> {
  let afterCommit: (() => Promise<void>) | undefined;
  const plan = await db.transaction(async (tx) => {
    await lockOwner(tx, owner);
    const paid = await planFromPayments(tx, owner, now);
    const invalidate = await setPlan(owner.userType, owner.userId, paid, { tx, deferInvalidation: true });
    if (invalidate) afterCommit = invalidate;
    return paid;
  });
  await afterCommit?.();
  return plan;
}

/**
 * Expires all due web subscriptions for one owner and updates their plan in the same transaction, so an interruption
 * never leaves a subscription marked expired while the account still holds the old plan.
 */
export async function expireWebSubscriptionsForOwner(owner: StoreOwner, now = new Date()): Promise<number> {
  let afterCommit: (() => Promise<void>) | undefined;
  const expired = await db.transaction(async (tx) => {
    await lockOwner(tx, owner);
    const due = await tx
      .select({ id: proSubscriptions.id })
      .from(proSubscriptions)
      .where(
        and(
          eq(proSubscriptions.userId, owner.userId),
          eq(proSubscriptions.userType, owner.userType),
          inArray(proSubscriptions.status, ["active", "cancelled"]),
          lte(proSubscriptions.endDate, now),
        ),
      );
    if (due.length === 0) return 0;
    await tx
      .update(proSubscriptions)
      .set({ status: "expired" })
      .where(inArray(proSubscriptions.id, due.map((row) => row.id)));
    const paid = await planFromPayments(tx, owner, now);
    const invalidate = await setPlan(owner.userType, owner.userId, paid, { tx, deferInvalidation: true });
    if (invalidate) afterCommit = invalidate;
    return due.length;
  });
  await afterCommit?.();
  return expired;
}

/** Ends a purchase whose time is up, unless it changed meanwhile. Whether it ended. */
export async function endStorePurchase(id: number, now = new Date()): Promise<boolean> {
  let afterCommit: (() => Promise<void>) | undefined;
  const ended = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(storePurchases).where(eq(storePurchases.id, id)).for("update");
    const state = row?.status as EntitlementState | undefined;
    if (!row || !(PAYING_STATES as readonly string[]).includes(row.status) || grantsAccess(state!, row.expiresAt, now)) return false;
    await tx.update(storePurchases).set({ status: "expired" }).where(eq(storePurchases.id, id));
    const owner: StoreOwner = { userId: row.userId, userType: row.userType === "oauth" ? "oauth" : "local" };
    await lockOwner(tx, owner);
    const plan = await planFromPayments(tx, owner, now);
    const invalidate = await setPlan(owner.userType, owner.userId, plan, { tx, deferInvalidation: true });
    if (invalidate) afterCommit = invalidate;
    return true;
  });
  await afterCommit?.();
  return ended;
}

/** A phone's report and the store's notice of one purchase arrive together: the one MySQL turned back goes again. */
export async function applyStoreEvent(event: StoreEvent): Promise<StoreEventResult> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await writeStoreEvent(event);
    } catch (error) {
      const code = (error as { cause?: { code?: string }; code?: string }).cause?.code ?? (error as { code?: string }).code;
      if (attempt >= 5 || (code !== "ER_LOCK_DEADLOCK" && code !== "ER_DUP_ENTRY")) throw error;
    }
  }
}

/** Whether the row already knows something later than this event. */
function isOutdated(purchase: typeof storePurchases.$inferSelect, event: StoreEvent, at: Date): boolean {
  const samePayment = purchase.purchaseToken === event.purchaseToken;
  // Taking back the payment the row stands on always counts, however much was heard about it since.
  if (event.takenBackPaymentAt && samePayment) return false;
  // Nothing else said of a payment Apple took back brings it back: Google reads its whole subscription again instead.
  if (event.store === "app_store" && samePayment && (purchase.status === "refunded" || purchase.status === "revoked")) return true;
  return Boolean(purchase.lastEventAt && purchase.lastEventAt.getTime() > at.getTime());
}

async function writeStoreEvent(event: StoreEvent): Promise<StoreEventResult> {
  const now = new Date();
  let afterCommit: (() => Promise<void>) | undefined;

  const result = await db.transaction(async (tx): Promise<StoreEventResult> => {
    const [inserted] = await tx
      .insert(storeEvents)
      .ignore()
      .values({
        store: event.store,
        eventId: event.eventId,
        eventType: event.eventType,
        purchaseKey: event.purchaseKey,
        eventTime: event.eventTime,
      });

    const [found] = await tx
      .select()
      .from(storePurchases)
      .where(and(eq(storePurchases.store, event.store), eq(storePurchases.originalTransactionId, event.purchaseKey)))
      .for("update");

    if (inserted.affectedRows === 0 && found) {
      return { outcome: "replayed", state: found.status as EntitlementState, plan: null };
    }

    let purchase = found;
    if (!purchase && event.replacesPurchaseKey) {
      // The same subscription under a new token: the row follows it and keeps its owner.
      const [previous] = await tx
        .select()
        .from(storePurchases)
        .where(
          and(
            eq(storePurchases.store, event.store),
            eq(storePurchases.originalTransactionId, event.replacesPurchaseKey),
          ),
        )
        .for("update");
      if (previous) {
        await tx
          .update(storePurchases)
          .set({ originalTransactionId: event.purchaseKey })
          .where(eq(storePurchases.id, previous.id));
        purchase = { ...previous, originalTransactionId: event.purchaseKey };
      }
    }

    if (purchase && event.owner) {
      if (purchase.userId !== event.owner.userId || purchase.userType !== event.owner.userType) {
        return { outcome: "owned_by_another_account" };
      }
    }
    const buyer = purchase ? null : event.owner ?? (await storeAccountOwner(event.accountToken, tx));
    if (!purchase && !buyer) return { outcome: "unknown_purchase" };

    // A payment taken back stands in the order of payments by when it was made, so one made after it still counts.
    const at = event.takenBackPaymentAt ?? event.eventTime;
    if (purchase && isOutdated(purchase, event, at)) {
      return { outcome: "stale", state: purchase.status as EntitlementState, plan: null };
    }

    const owner: StoreOwner = purchase
      ? { userId: purchase.userId, userType: purchase.userType === "oauth" ? "oauth" : "local" }
      : buyer!;
    const isTest = Boolean(event.isTest || purchase?.isTest);
    // Only gate test purchases when the event grants or extends paid access so revocations, refunds,
    // expirations, and non-extending cancellations still downgrade accounts removed from the tester list.
    const grantsOrExtends =
      grantsAccess(event.state, event.expiresAt, now) &&
      !(
        purchase &&
        event.state === "cancelled" &&
        purchase.expiresAt !== null &&
        event.expiresAt !== null &&
        event.expiresAt.getTime() <= purchase.expiresAt.getTime()
      );
    if (isTest && grantsOrExtends && !(await isAllowedTestBuyer(owner, tx))) {
      return { outcome: "test_purchase_not_allowed" };
    }
    const values = {
      storeProductId: event.productId,
      purchaseToken: event.purchaseToken,
      status: event.state,
      isTest,
      expiresAt: event.expiresAt,
      lastEventAt: at,
    };
    if (purchase) {
      await tx.update(storePurchases).set(values).where(eq(storePurchases.id, purchase.id));
    } else {
      await tx.insert(storePurchases).values({
        ...values,
        userId: owner.userId,
        userType: owner.userType,
        store: event.store,
        originalTransactionId: event.purchaseKey,
      });
    }

    const plan = await planFromPayments(tx, owner, now);
    const invalidate = await setPlan(owner.userType, owner.userId, plan, { tx, deferInvalidation: true });
    if (invalidate) afterCommit = invalidate;
    return { outcome: "applied", state: event.state, plan };
  });

  await afterCommit?.();
  if (result.outcome !== "applied") {
    log.info({ event: "store_event.not_applied", store: event.store, outcome: result.outcome }, "store event skipped");
  }
  return result;
}

/**
 * The value the app passes to the store with a purchase, so a store record can be tied to the account that bought
 * it. A UUID, because App Store accepts nothing else, derived with a secret so it says nothing about the account.
 */
export function storeAccountToken(owner: StoreOwner): string {
  const hex = createHmac("sha256", env.JWT_SECRET)
    .update(`store-account:${owner.userType}:${owner.userId}`)
    .digest("hex");
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Keeps the value an account buys with, before it buys: from then on a store's notice alone finds the account. */
export async function rememberStoreAccount(owner: StoreOwner): Promise<string> {
  const token = storeAccountToken(owner);
  await db.insert(storeAccounts).ignore().values({ token, userId: owner.userId, userType: owner.userType });
  return token;
}

/** The account a purchase was made with, or null when the value is none of ours. */
export async function storeAccountOwner(
  token: string | null | undefined,
  reader: Pick<typeof db, "select"> = db,
): Promise<StoreOwner | null> {
  if (!token || token.length > 36) return null;
  const [row] = await reader.select().from(storeAccounts).where(eq(storeAccounts.token, token.toLowerCase())).limit(1);
  return row ? { userId: row.userId, userType: row.userType === "oauth" ? "oauth" : "local" } : null;
}

/** Whether a purchase made with this value is the account's own. One made without a value belongs to who holds it. */
export async function isOwnStoreAccount(owner: StoreOwner, token: string | null): Promise<boolean> {
  if (!token || token.toLowerCase() === storeAccountToken(owner)) return true;
  const holder = await storeAccountOwner(token);
  return holder !== null && holder.userId === owner.userId && holder.userType === owner.userType;
}
