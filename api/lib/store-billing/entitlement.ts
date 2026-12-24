/**
 * What a store subscription's state means, as pure rules. The state itself lives only in `store_purchases`
 * (see ledger.ts): a process keeps nothing, so any number of API replicas agree.
 */

export const STORE_IDS = ["google_play", "app_store"] as const;
export type StoreId = (typeof STORE_IDS)[number];

/** The subscriptions sold in the stores. A purchase of anything else is refused. */
export const STORE_PRODUCT_IDS = ["pro_monthly", "pro_yearly", "ultra_monthly"] as const;

/** Maps a store SKU (`pro_monthly`, `pro_yearly`, `ultra_monthly`) to its user entitlement tier. */
export function entitlementForStoreProduct(productId: string | null | undefined): "pro" | "ultra" {
  return productId?.toLowerCase().includes("ultra") ? "ultra" : "pro";
}

export type EntitlementState =
  | "active"
  | "in_grace_period"
  | "on_hold"
  | "paused"
  | "cancelled"
  | "expired"
  | "refunded"
  | "revoked"
  | "pending";

/** The states a person is paying in; each ends by its date. */
export const PAYING_STATES = ["active", "cancelled", "in_grace_period"] as const satisfies readonly EntitlementState[];

/** The states in which the store still takes money, or will as soon as it can: only cancelling at the store ends that. */
export const CHARGING_STATES = ["active", "in_grace_period", "on_hold", "paused"] as const satisfies readonly EntitlementState[];

/**
 * How long a renewing subscription keeps its plan past the end of its period while the store has not said what became
 * of it. Google keeps a declined renewal active for a day before it says anything.
 */
export const RENEWAL_MARGIN_MS = 48 * 60 * 60 * 1000;

/**
 * Whether a state grants the paid plan at `now`. A cancelled subscription runs until its paid period ends; one that
 * renews, or is in its grace period, also has the margin.
 */
export function grantsAccess(state: EntitlementState, expiresAt: Date | null, now: Date): boolean {
  if (expiresAt === null || !(PAYING_STATES as readonly EntitlementState[]).includes(state)) return false;
  const margin = state === "cancelled" ? 0 : RENEWAL_MARGIN_MS;
  return expiresAt.getTime() + margin > now.getTime();
}
