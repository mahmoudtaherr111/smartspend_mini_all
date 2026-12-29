/**
 * Sandbox and license-test store purchases: only listed tester or store-reviewer accounts receive Pro from them, and
 * they stay out of the admin money totals and revenue estimate.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { db } from "../api/queries/connection";
import { applyStoreEvent, type StoreEvent } from "../api/lib/store-billing";
import { appRouter } from "../api/router";
import { localUsers, storeEvents, storePurchases, systemSettings } from "../db/schema";
import { invalidateSettingsCache } from "../api/lib/settings-cache";

const describeWithDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const ORDINARY = 89_201;
const TESTER = 89_202;
const PAYING = 89_203;
const ADMIN = 89_209;
const ids = [ORDINARY, TESTER, PAYING, ADMIN];
const keys = ["test-purchase-ordinary", "test-purchase-tester", "real-purchase-paying"];
const inAMonth = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);

function event(overrides: Partial<StoreEvent> & { purchaseKey: string; eventId: string }): StoreEvent {
  return {
    store: "app_store",
    purchaseToken: `tx-${overrides.eventId}`,
    productId: "pro_monthly",
    state: "active",
    expiresAt: inAMonth,
    eventType: "confirm",
    eventTime: new Date(),
    owner: { userId: ORDINARY, userType: "local" },
    ...overrides,
  };
}

async function planOf(userId: number) {
  const [row] = await db.select({ plan: localUsers.plan }).from(localUsers).where(eq(localUsers.id, userId));
  return row?.plan;
}

async function clean() {
  await db.delete(storePurchases).where(inArray(storePurchases.userId, ids));
  await db.delete(storeEvents).where(inArray(storeEvents.purchaseKey, keys));
  await db.delete(localUsers).where(inArray(localUsers.id, ids));
  await db.delete(systemSettings).where(eq(systemSettings.key, "store_test_accounts"));
  invalidateSettingsCache();
}

describeWithDatabase("sandbox and test store purchases", () => {
  beforeEach(async () => {
    await clean();
    for (const id of ids) {
      await db.insert(localUsers).values({
        id,
        name: `Store ${id}`,
        phone: `0109${id}`,
        email: `store_${id}@example.invalid`,
        password: "x",
        plan: "free",
        role: id === ADMIN ? "admin" : "user",
      });
    }
    await db
      .insert(systemSettings)
      .values({ key: "store_test_accounts", value: `local:${TESTER}` })
      .onDuplicateKeyUpdate({ set: { value: `local:${TESTER}` } });
    invalidateSettingsCache();
  });

  afterAll(clean);

  it("refuses a test purchase for an account that is not listed as a tester", async () => {
    const res = await applyStoreEvent(
      event({
        purchaseKey: keys[0],
        eventId: "test-purchase-1",
        owner: { userId: ORDINARY, userType: "local" },
        isTest: true,
      }),
    );
    expect(res).toEqual({ outcome: "test_purchase_not_allowed" });
    expect(await planOf(ORDINARY)).toBe("free");
    const rows = await db.select().from(storePurchases).where(eq(storePurchases.userId, ORDINARY));
    expect(rows).toEqual([]);
  });

  it("grants Pro to a listed tester, marks the row as test, and leaves it out of the money page", async () => {
    const testerRes = await applyStoreEvent(
      event({
        purchaseKey: keys[1],
        eventId: "test-purchase-2",
        owner: { userId: TESTER, userType: "local" },
        isTest: true,
      }),
    );
    expect(testerRes).toMatchObject({ outcome: "applied", plan: "pro" });
    expect(await planOf(TESTER)).toBe("pro");

    const [stored] = await db.select().from(storePurchases).where(eq(storePurchases.userId, TESTER));
    expect(stored?.isTest).toBe(true);

    const admin = appRouter.createCaller({
      user: { id: ADMIN, name: "Admin", type: "local", role: "admin", plan: "free", staffUntil: Date.now() + 3_600_000 },
      req: new Request("http://localhost/api/trpc"),
      ip: "127.0.0.1",
    } as never);

    const beforePaid = await admin.adminConsole.money();
    expect(beforePaid.latest.some((row) => row.userId === TESTER)).toBe(false);
    const appStoreBefore = beforePaid.activeByStore.find((row) => row.store === "app_store")?.count ?? 0;

    await applyStoreEvent(
      event({
        purchaseKey: keys[2],
        eventId: "test-purchase-3",
        owner: { userId: PAYING, userType: "local" },
        isTest: false,
      }),
    );

    const afterPaid = await admin.adminConsole.money();
    const appStoreAfter = afterPaid.activeByStore.find((row) => row.store === "app_store")?.count ?? 0;
    expect(appStoreAfter).toBe(appStoreBefore + 1);
    expect(afterPaid.latest.some((row) => row.userId === PAYING)).toBe(true);
    expect(afterPaid.latest.some((row) => row.userId === TESTER)).toBe(false);
    expect(afterPaid.monthlyRevenueEstimate).toBeGreaterThan(beforePaid.monthlyRevenueEstimate);
  });

  it("still applies revocation and expiry to downgrade an account removed from the tester list, while refusing renewals", async () => {
    const granted = await applyStoreEvent(
      event({
        purchaseKey: keys[1],
        eventId: "test-purchase-grant",
        owner: { userId: TESTER, userType: "local" },
        isTest: true,
        eventTime: new Date(Date.now() - 60_000),
      }),
    );
    expect(granted).toMatchObject({ outcome: "applied", plan: "pro" });
    expect(await planOf(TESTER)).toBe("pro");

    // Remove TESTER from the allowed tester list.
    await db.delete(systemSettings).where(eq(systemSettings.key, "store_test_accounts"));
    invalidateSettingsCache();

    // A renewal / extension must still be refused now that TESTER is no longer listed.
    const renewal = await applyStoreEvent(
      event({
        purchaseKey: keys[1],
        eventId: "test-purchase-renew-denied",
        owner: { userId: TESTER, userType: "local" },
        isTest: true,
        state: "active",
        expiresAt: new Date(Date.now() + 60 * 24 * 60 * 60 * 1000),
        eventType: "DID_RENEW",
        eventTime: new Date(Date.now() - 30_000),
      }),
    );
    expect(renewal).toEqual({ outcome: "test_purchase_not_allowed" });

    // A revocation must still apply and downgrade the removed tester back to free.
    const revoked = await applyStoreEvent(
      event({
        purchaseKey: keys[1],
        eventId: "test-purchase-revoke-after-removal",
        owner: { userId: TESTER, userType: "local" },
        isTest: true,
        state: "revoked",
        expiresAt: new Date(Date.now() - 1_000),
        eventType: "REVOKE",
        eventTime: new Date(),
      }),
    );
    expect(revoked).toMatchObject({ outcome: "applied", state: "revoked", plan: "free" });
    expect(await planOf(TESTER)).toBe("free");
  });
});
