/**
 * What a store says about a purchase, written through the ledger: when a phone reports it, when the store sends a
 * notice, and when the server asks because a period ended.
 */
import type { storePurchases } from "../../../db/schema";
import { createLogger } from "../log";
import {
  fetchAppleSubscription,
  isAppStoreApiConfigured,
  type ParsedAppleEvent,
  type VerifiedAppleTransaction,
} from "./apple-app-store-verifier";
import { grantsAccess, PAYING_STATES, type EntitlementState } from "./entitlement";
import {
  acknowledgeGooglePurchase,
  fetchGoogleSubscription,
  googlePurchaseKey,
  isGooglePlayConfigured,
  type GoogleSubscription,
} from "./google-play-verifier";
import { applyStoreEvent, isOwnStoreAccount, type StoreEventResult, type StoreOwner } from "./ledger";

const log = createLogger("store-billing");

/**
 * Tells Google the purchase was delivered; without it Google gives the money back after three days. Asked for as long
 * as Google says it has not been told, whatever the ledger already knew. False when Google did not take it.
 */
async function acknowledge(purchase: GoogleSubscription, purchaseToken: string, fetcher?: typeof fetch): Promise<boolean> {
  if (purchase.acknowledged || !(PAYING_STATES as readonly EntitlementState[]).includes(purchase.state)) return true;
  try {
    await acknowledgeGooglePurchase(purchaseToken, purchase.productId, fetcher);
    return true;
  } catch (err) {
    log.warn({ event: "google_play.acknowledge_failed", err }, "Google did not take an acknowledgement");
    return false;
  }
}

/** Asks Google what a purchase token is now and records it. */
export async function recordGooglePurchase(
  input: {
    purchaseToken: string;
    /** The account whose phone sent it, or null when nobody claims it. */
    owner: StoreOwner | null;
    eventType: string;
    /** The notice's own id; what the server asks for itself is told apart by what Google answered. */
    eventId?: string;
    notificationType?: number;
  },
  options: { fetcher?: typeof fetch } = {},
): Promise<{ result: StoreEventResult; acknowledged: boolean }> {
  const { purchaseToken, owner } = input;
  const purchase = await fetchGoogleSubscription(purchaseToken, { notificationType: input.notificationType, fetcher: options.fetcher });
  if (!purchase) return { result: { outcome: "unknown_purchase" }, acknowledged: true };
  if (owner && !(await isOwnStoreAccount(owner, purchase.accountToken))) {
    return { result: { outcome: "owned_by_another_account" }, acknowledged: true };
  }
  const purchaseKey = googlePurchaseKey(purchaseToken);
  const result = await applyStoreEvent({
    store: "google_play",
    purchaseKey,
    replacesPurchaseKey: purchase.linkedPurchaseToken ? googlePurchaseKey(purchase.linkedPurchaseToken) : null,
    purchaseToken,
    productId: purchase.productId,
    state: purchase.state,
    expiresAt: purchase.expiresAt,
    eventId: input.eventId ?? `${input.eventType}:${purchase.orderId ?? purchaseKey}:${purchase.state}:${purchase.expiresAt?.getTime() ?? 0}`,
    eventType: input.eventType,
    eventTime: purchase.readAt,
    owner,
    accountToken: purchase.accountToken,
    isTest: purchase.isTest,
  });
  const delivered = "state" in result;
  return { result, acknowledged: delivered ? await acknowledge(purchase, purchaseToken, options.fetcher) : true };
}

/** Records a transaction Apple signed and a phone sent. */
export async function recordAppleTransaction(tx: VerifiedAppleTransaction, owner: StoreOwner): Promise<StoreEventResult> {
  if (!(await isOwnStoreAccount(owner, tx.accountToken))) return { outcome: "owned_by_another_account" };
  const state: EntitlementState = tx.revoked ? "revoked" : grantsAccess("active", tx.expiresAt, new Date()) ? "active" : "expired";
  return applyStoreEvent({
    store: "app_store",
    purchaseKey: tx.originalTransactionId,
    purchaseToken: tx.transactionId,
    productId: tx.productId,
    state,
    expiresAt: tx.expiresAt,
    eventId: `confirm:${tx.transactionId}:${state}`,
    eventType: "confirm",
    eventTime: tx.happenedAt,
    takenBackPaymentAt: tx.revoked ? tx.paidAt : null,
    owner,
    isTest: tx.isTest,
  });
}

/** Records a notice Apple signed. */
export async function recordAppleNotice(notice: ParsedAppleEvent): Promise<StoreEventResult> {
  return applyStoreEvent({
    store: "app_store",
    purchaseKey: notice.originalTransactionId,
    purchaseToken: notice.transactionId,
    productId: notice.productId,
    state: notice.state,
    expiresAt: notice.expiresAt,
    eventId: notice.notificationUUID,
    eventType: `asn:${notice.notificationType}`,
    eventTime: notice.signedAt,
    takenBackPaymentAt: notice.state === "refunded" || notice.state === "revoked" ? notice.paidAt : null,
    owner: null,
    accountToken: notice.accountToken,
    isTest: notice.isTest,
  });
}

type StoredPurchase = Pick<
  typeof storePurchases.$inferSelect,
  "store" | "originalTransactionId" | "purchaseToken" | "storeProductId" | "status" | "expiresAt"
> & { isTest?: boolean };

/** What the store says of a recorded purchase now; undefined when the server has no way to ask this store. */
async function askStore(purchase: StoredPurchase, options: { fetcher?: typeof fetch; trustedRootPem?: string }) {
  if (purchase.store === "google_play") {
    return isGooglePlayConfigured() ? fetchGoogleSubscription(purchase.purchaseToken, options) : undefined;
  }
  return isAppStoreApiConfigured() ? fetchAppleSubscription(purchase.originalTransactionId, options) : undefined;
}

/** Asks the store what became of a recorded purchase and writes what changed. Throws when the store does not answer. */
export async function refreshStorePurchase(
  purchase: StoredPurchase,
  options: { fetcher?: typeof fetch; trustedRootPem?: string } = {},
): Promise<void> {
  const readAt = new Date();
  const current = await askStore(purchase, options);
  if (current === undefined) return;
  // A purchase the store no longer knows is over.
  const state = current?.state ?? "expired";
  const expiresAt = current?.expiresAt ?? purchase.expiresAt;
  const sameEnd = Math.abs((expiresAt?.getTime() ?? 0) - (purchase.expiresAt?.getTime() ?? 0)) < 1000;
  if (state === purchase.status && sameEnd) return;
  await applyStoreEvent({
    store: purchase.store === "google_play" ? "google_play" : "app_store",
    purchaseKey: purchase.originalTransactionId,
    purchaseToken: current && "transactionId" in current ? current.transactionId : purchase.purchaseToken,
    productId: current?.productId ?? purchase.storeProductId,
    state,
    expiresAt,
    eventId: `check:${purchase.originalTransactionId}:${readAt.getTime()}`,
    eventType: "check",
    eventTime: current?.readAt ?? readAt,
    owner: null,
    isTest: current?.isTest ?? purchase.isTest,
  });
}
