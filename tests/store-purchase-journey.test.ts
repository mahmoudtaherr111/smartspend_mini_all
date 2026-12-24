/**
 * What a person who paid in a store gets when the phone, the store's notice or the store itself is late: the purchase
 * finds its account, a renewal nobody announced keeps the plan, and an ended one ends. Google's side is a fake `fetch`.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { exportPKCS8, generateKeyPair } from "jose";

const store = vi.hoisted(() => ({
  GOOGLE_PLAY_PUBSUB_AUDIENCE: "https://api.example.test/api/webhooks/google-play",
  GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT: "pubsub@example.iam.gserviceaccount.com",
  GOOGLE_PLAY_SERVICE_ACCOUNT_JSON: "" as string,
}));
vi.mock("../api/lib/env", async (importOriginal) => {
  const original = await importOriginal<typeof import("../api/lib/env")>();
  return { ...original, env: new Proxy(original.env, { get: (target, key) => (key in store ? store[key as keyof typeof store] : target[key as keyof typeof target]) }) };
});

import { proRouter } from "../api/pro-router";
import { runSubscriptionExpiryJob } from "../api/jobs/subscription-expiry-job";
import { recordAppleNotice, recordAppleTransaction, recordGooglePurchase, rememberStoreAccount, type VerifiedAppleTransaction } from "../api/lib/store-billing";
import { db } from "../api/queries/connection";
import { localUsers, storeAccounts, storePurchases, users } from "../db/schema";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const withDatabase = describe.runIf(process.env.RUN_DB_INTEGRATION === "1");

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const buyer = { userId: 89_201, userType: "local" as const };
const googleBuyer = { userId: 89_201, userType: "oauth" as const };
const stranger = { userId: 89_202, userType: "local" as const };
const from = (ms: number) => new Date(Math.floor((Date.now() + ms) / 1000) * 1000);

type Google = { state?: string; expiresAt?: Date; mark?: string; order?: string; acknowledged?: boolean; down?: boolean; acknowledgeDown?: boolean };

/** Google's three addresses, answering what the test says; `acknowledged` turns true when it is told. */
function google(answer: Google) {
  const calls = { acknowledge: 0 };
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com")) return new Response(JSON.stringify({ access_token: "a", expires_in: 3600 }));
    if (url.endsWith(":acknowledge")) {
      calls.acknowledge += 1;
      if (answer.acknowledgeDown) return new Response("{}", { status: 503 });
      answer.acknowledged = true;
      return new Response("{}");
    }
    if (answer.down) return new Response("{}", { status: 503 });
    return new Response(
      JSON.stringify({
        subscriptionState: `SUBSCRIPTION_STATE_${answer.state ?? "ACTIVE"}`,
        acknowledgementState: answer.acknowledged ? "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED" : "ACKNOWLEDGEMENT_STATE_PENDING",
        latestOrderId: answer.order ?? "GPA.1",
        ...(answer.mark ? { externalAccountIdentifiers: { obfuscatedExternalAccountId: answer.mark } } : {}),
        lineItems: [{ productId: "pro_monthly", expiryTime: (answer.expiresAt ?? from(30 * DAY)).toISOString() }],
      }),
    );
  }) as typeof fetch;
  return { fetcher, calls };
}

const planOf = async (who: { userId: number; userType: "local" | "oauth" }) => {
  const table = who.userType === "oauth" ? users : localUsers;
  return (await db.select({ plan: table.plan }).from(table).where(eq(table.id, who.userId)))[0]?.plan;
};
const rows = () => db.select().from(storePurchases).where(inArray(storePurchases.userId, [buyer.userId, stranger.userId]));
const caller = (who: { userId: number; userType: "local" | "oauth" }) =>
  proRouter.createCaller({
    user: { id: who.userId, name: "test", role: "user", plan: "free", type: who.userType },
    req: new Request("http://localhost/"),
    ip: "10.0.0.9",
  } as never);

async function clean() {
  const ids = [buyer.userId, stranger.userId];
  await db.delete(storePurchases).where(inArray(storePurchases.userId, ids));
  await db.delete(storeAccounts).where(inArray(storeAccounts.userId, ids));
  await db.delete(localUsers).where(inArray(localUsers.id, ids));
  await db.delete(users).where(eq(users.id, googleBuyer.userId));
}

withDatabase("a purchase the phone did not report", () => {
  let token = "";
  let notice = 0;
  const hear = (fetcher: typeof fetch, eventId = `notice-${token}-${++notice}`, notificationType = 4) =>
    recordGooglePurchase({ purchaseToken: token, owner: null, eventId, eventType: `rtdn:${notificationType}`, notificationType }, { fetcher });

  beforeAll(async () => {
    const { privateKey } = await generateKeyPair("RS256", { extractable: true });
    store.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON = JSON.stringify({ client_email: "play@example.test", private_key: await exportPKCS8(privateKey) });
  });
  beforeEach(async () => {
    await clean();
    vi.unstubAllGlobals();
    token = `journey-${Date.now()}-${Math.random()}`;
    for (const who of [buyer, stranger]) {
      await db.insert(localUsers).values({ id: who.userId, name: "test", phone: `0100${who.userId}`, password: "x", plan: "free", role: "user" });
    }
    await db.insert(users).values({ id: googleBuyer.userId, unionId: `journey-${googleBuyer.userId}`, name: "test", plan: "free" } as never);
  });
  afterAll(clean);

  it("turns the plan on from Google's notice alone, for the right one of two accounts with one number", async () => {
    const { accountToken } = await caller(googleBuyer).storeBilling();
    await caller(buyer).storeBilling();
    const { fetcher, calls } = google({ mark: accountToken });

    const { result, acknowledged } = await hear(fetcher);

    expect(result).toMatchObject({ outcome: "applied", plan: "pro" });
    expect(acknowledged).toBe(true);
    expect(calls.acknowledge).toBe(1);
    expect(await planOf(googleBuyer)).toBe("pro");
    expect(await planOf(buyer)).toBe("free");
  });

  it("asks for the notice again until Google takes the acknowledgement", async () => {
    const mark = await rememberStoreAccount(buyer);
    const answer: Google = { mark, acknowledgeDown: true };
    const { fetcher, calls } = google(answer);

    await expect(hear(fetcher, `same-${token}`)).resolves.toMatchObject({ acknowledged: false });
    answer.acknowledgeDown = false;
    await expect(hear(fetcher, `same-${token}`)).resolves.toMatchObject({ result: { outcome: "replayed" }, acknowledged: true });

    expect(calls.acknowledge).toBe(2);
    expect(await planOf(buyer)).toBe("pro");
  });

  it("does not fail the person's confirmation, or forget the acknowledgement, when Google does not take it", async () => {
    const mark = await rememberStoreAccount(buyer);
    const answer: Google = { mark, acknowledgeDown: true };
    const { fetcher, calls } = google(answer);
    vi.stubGlobal("fetch", fetcher);

    await expect(caller(buyer).verifyStorePurchase({ store: "google_play", purchaseToken: token })).resolves.toMatchObject({ state: "active" });
    answer.acknowledgeDown = false;
    await expect(caller(buyer).verifyStorePurchase({ store: "google_play", purchaseToken: token })).resolves.toMatchObject({ state: "active" });

    expect(calls.acknowledge).toBe(2);
  });

  it("keeps one row when the phone and the notice arrive together", async () => {
    const mark = await rememberStoreAccount(buyer);
    const { fetcher } = google({ mark });

    await Promise.all([
      hear(fetcher),
      recordGooglePurchase({ purchaseToken: token, owner: buyer, eventType: "confirm" }, { fetcher }),
      hear(fetcher),
      recordGooglePurchase({ purchaseToken: token, owner: buyer, eventType: "confirm" }, { fetcher }),
    ]);

    expect(await rows()).toHaveLength(1);
    expect(await planOf(buyer)).toBe("pro");
  });

  it("waits for a cash payment, and turns the plan on when it completes with the app closed", async () => {
    const mark = await rememberStoreAccount(buyer);
    const { fetcher, calls } = google({ mark, state: "PENDING" });
    vi.stubGlobal("fetch", fetcher);
    await expect(caller(buyer).verifyStorePurchase({ store: "google_play", purchaseToken: token })).resolves.toMatchObject({ state: "pending" });
    expect(calls.acknowledge).toBe(0);
    expect(await planOf(buyer)).toBe("free");

    await hear(google({ mark }).fetcher);

    expect(await planOf(buyer)).toBe("pro");
  });

  it("leaves a purchase made with a value of nobody's alone, and refuses another account's", async () => {
    const { fetcher, calls } = google({ mark: "00000000-0000-4000-8000-000000000000" });
    await expect(hear(fetcher)).resolves.toMatchObject({ result: { outcome: "unknown_purchase" } });
    expect(calls.acknowledge).toBe(0);

    vi.stubGlobal("fetch", google({ mark: await rememberStoreAccount(buyer) }).fetcher);
    await expect(caller(stranger).verifyStorePurchase({ store: "google_play", purchaseToken: token })).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await planOf(stranger)).toBe("free");
  });

  describe("when the paid period ends", () => {
    async function subscribed(state: string, endedAgo: number) {
      const mark = await rememberStoreAccount(buyer);
      await hear(google({ mark, state, expiresAt: from(-endedAgo) }).fetcher);
      await db.update(localUsers).set({ plan: "pro" }).where(eq(localUsers.id, buyer.userId));
      return mark;
    }
    const status = async () => (await rows())[0].status;

    it("keeps a person whose renewal nobody announced", async () => {
      const mark = await subscribed("ACTIVE", HOUR);
      const renewed = from(30 * DAY);

      await runSubscriptionExpiryJob({ fetcher: google({ mark, order: "GPA.1..0", expiresAt: renewed }).fetcher });

      expect(await planOf(buyer)).toBe("pro");
      expect((await rows())[0]).toMatchObject({ status: "active", expiresAt: renewed });
    });

    it("keeps them while Google silently retries a declined renewal, and ends when it gives up", async () => {
      const mark = await subscribed("ACTIVE", 20 * HOUR);
      const { expiresAt } = (await rows())[0];
      await runSubscriptionExpiryJob({ fetcher: google({ mark, expiresAt: expiresAt! }).fetcher });
      expect(await planOf(buyer)).toBe("pro");
      await expect(caller(buyer).myPlan()).resolves.toMatchObject({ plan: "pro" });

      await runSubscriptionExpiryJob({ fetcher: google({ mark, state: "ON_HOLD", expiresAt: expiresAt! }).fetcher });

      expect(await planOf(buyer)).toBe("free");
      expect(await status()).toBe("on_hold");
    });

    it("waits two days for a store that does not answer, and no longer", async () => {
      await subscribed("ACTIVE", 47 * HOUR);
      const silent = { fetcher: google({ down: true }).fetcher };
      await runSubscriptionExpiryJob(silent);
      expect(await planOf(buyer)).toBe("pro");

      await runSubscriptionExpiryJob({ ...silent, now: from(2 * HOUR) });

      expect(await planOf(buyer)).toBe("free");
      expect(await status()).toBe("expired");
    });

    it("ends a cancelled subscription and a finished grace period", async () => {
      const mark = await subscribed("CANCELED", HOUR);
      await runSubscriptionExpiryJob({ fetcher: google({ down: true }).fetcher });
      expect(await planOf(buyer)).toBe("free");

      await clean();
      await db.insert(localUsers).values({ id: buyer.userId, name: "test", phone: `0100${buyer.userId}`, password: "x", plan: "pro", role: "user" });
      await rememberStoreAccount(buyer);
      token = `${token}-grace`;
      await hear(google({ mark, state: "IN_GRACE_PERIOD", expiresAt: from(-90 * DAY) }).fetcher);
      await runSubscriptionExpiryJob({ fetcher: google({ down: true }).fetcher });
      expect(await planOf(buyer)).toBe("free");
      expect(await status()).toBe("expired");
    });
  });

  describe("what an iPhone sends late", () => {
    const transaction = (month: number, over: Partial<VerifiedAppleTransaction> = {}): VerifiedAppleTransaction => ({
      originalTransactionId: `apple-${token}`,
      transactionId: `apple-${token}-${month}`,
      productId: "pro_monthly",
      expiresAt: from((30 * month + 15) * DAY),
      accountToken: null,
      revoked: false,
      happenedAt: from((30 * month - 15) * DAY),
      paidAt: from((30 * month - 15) * DAY),
      ...over,
    });

    it("cannot put last month over this month, in any order", async () => {
      await recordAppleTransaction(transaction(0), buyer);
      await recordAppleTransaction(transaction(-1), buyer);
      expect(await planOf(buyer)).toBe("pro");
      expect((await rows())[0]).toMatchObject({ status: "active", expiresAt: transaction(0).expiresAt });
    });

    it("cannot bring back a refunded purchase", async () => {
      await recordAppleTransaction(transaction(0, { transactionId: `${token}-first` }), buyer);
      await recordAppleTransaction(transaction(0, { revoked: true, happenedAt: from(-HOUR) }), buyer);
      await expect(recordAppleTransaction(transaction(0), buyer)).resolves.toMatchObject({ outcome: "stale", state: "revoked" });
      expect(await planOf(buyer)).toBe("free");
    });

    const notice = (month: number, state: "active" | "cancelled" | "refunded" | "revoked", signedAt: Date) => {
      const { transactionId, originalTransactionId, productId, expiresAt, paidAt } = transaction(month);
      return recordAppleNotice({
        transactionId, originalTransactionId, productId, expiresAt, paidAt, signedAt, state,
        notificationUUID: `${token}-${month}-${state}-${signedAt.getTime()}`,
        accountToken: null,
        notificationType: "TEST",
      });
    };

    it("keeps this month when last month's payment is refunded", async () => {
      await recordAppleTransaction(transaction(-1), buyer);
      await notice(0, "active", from(-14 * DAY));
      await expect(notice(-1, "refunded", from(-HOUR))).resolves.toMatchObject({ outcome: "stale", state: "active" });
      expect(await planOf(buyer)).toBe("pro");
      await expect(recordAppleTransaction(transaction(0), buyer)).resolves.toMatchObject({ state: "active" });
      expect(await planOf(buyer)).toBe("pro");
    });

    it("gives the plan back when the refunded payment was the last one heard of and a later one is paid", async () => {
      await recordAppleTransaction(transaction(-1), buyer);
      await notice(-1, "refunded", from(-HOUR));
      expect(await planOf(buyer)).toBe("free");
      await expect(recordAppleTransaction(transaction(0), buyer)).resolves.toMatchObject({ outcome: "applied", plan: "pro" });
    });

    it("ends the plan when the payment it stands on is refunded, whatever is said of that payment later", async () => {
      await recordAppleTransaction(transaction(-1), buyer);
      await notice(0, "active", from(-14 * DAY));
      await expect(notice(0, "refunded", from(-2 * HOUR))).resolves.toMatchObject({ outcome: "applied", plan: "free" });
      for (const late of [() => recordAppleTransaction(transaction(0), buyer), () => recordAppleTransaction(transaction(-1), buyer), () => notice(0, "cancelled", from(-HOUR))]) {
        await expect(late()).resolves.toMatchObject({ outcome: expect.stringMatching(/stale|replayed/), state: "refunded" });
      }
      expect(await planOf(buyer)).toBe("free");
    });

    it("hears of a refund of a renewal nobody announced", async () => {
      await recordAppleTransaction(transaction(-1), buyer);
      await expect(notice(0, "refunded", from(-HOUR))).resolves.toMatchObject({ outcome: "applied", state: "refunded" });
      expect(await planOf(buyer)).toBe("free");
    });
  });

  it("forgets an account's store value with the account", async () => {
    await rememberStoreAccount(buyer);
    const { purgeUserData } = await import("../api/services/user-purge-service");
    await db.transaction((tx) => purgeUserData(tx, buyer.userId, buyer.userType));
    expect(await db.select().from(storeAccounts).where(and(eq(storeAccounts.userId, buyer.userId), eq(storeAccounts.userType, buyer.userType)))).toHaveLength(0);
  });
});
