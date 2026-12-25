/**
 * What a phone's queue meets on the server: a batch with one message that is not right, a large batch, past messages
 * sent again by an inbox import, a late message, a full month, and a long queue of messages to read. Real MySQL; the
 * model is a stub that reads these invented messages.
 */
import { and, eq, sql } from "drizzle-orm";
import { Hono } from "hono";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { captureAiJobs, captureConsents, captureDevices, captureEvents, captureMarkers, captureSignals, captureUsage, expenseDailyRollups, expenses, inAppNotifications, ledgerCommitmentJobs, localUsers, systemSettings, userWallets } from "../db/schema";
import { db } from "../api/queries/connection";
import { registerCaptureRoutes } from "../api/capture-v1-routes";
import { businessDateKey, parseBusinessInstant } from "../api/lib/app-time";
import { drainCaptureModel, takeDueJob } from "../api/lib/capture/ai-queue";
import { invalidateCaptureCatalog, syncCaptureSeed } from "../api/lib/capture/catalog";
import { CAPTURE_CONSENT_TEXT_VERSION, setCaptureConsent } from "../api/lib/capture/consent";
import { registerCaptureDevice } from "../api/lib/capture/devices";
import { captureUsageOf, ingestSignals } from "../api/lib/capture/intake";
import { checkCaptureReply, labelAmounts, proposeCapturePosting, type CaptureModelReply } from "../api/lib/capture/model-contract";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { deleteLedgerEntry, updateLedgerEntry } from "../api/services/ledger-writer";
import { walletBalancesNow } from "../api/services/wallet-balance-now";

const model = vi.hoisted(() => ({ calls: 0 }));
vi.mock("../api/lib/capture/model-reader", async (original) => ({
  ...(await original<typeof import("../api/lib/capture/model-reader")>()),
  readCaptureWithModel: vi.fn(async ({ text }: { text: string }) => {
    model.calls++;
    const labelled = labelAmounts(text);
    const labelOf = (words: RegExp) => { const value = words.exec(text)?.[1]; return value ? labelled.amounts.find((item) => item.value === Number(value))?.label ?? null : null; };
    const kind = /استرداد/.test(text) ? "refund" : /^تم سداد/.test(text) ? "card_payment" : /تحويل/.test(text) ? "transfer" : /^رسوم/.test(text) ? "fee" : "purchase";
    const fee = labelOf(/شامل رسوم EGP ([\d.]+)/u);
    const reply: CaptureModelReply = { status: "completed", kind, direction: /استرداد|تحويل وارد/.test(text) ? "in" : "out",
      amount: labelled.amounts[0]?.label ?? null, amountEgp: null, fee, feeIncluded: fee ? true : null, balance: labelOf(/الرصيد EGP ([\d.]+)/u),
      party: kind === "transfer" ? "Mona Adel" : kind === "fee" ? null : /عند ([A-Z][A-Z0-9 ]+?)(?: يوم|\.|$)/u.exec(text)?.[1] ?? null,
      partyType: kind === "transfer" ? "person" : kind === "fee" ? "bank" : "merchant", method: "card", category: null, subcategory: null, recurring: false };
    const check = checkCaptureReply(reply, labelled);
    if (!check.ok) return { outcome: "invalid_reply" };
    return { outcome: "read", check, proposal: proposeCapturePosting(check), model: "stub-model", provider: "stub" };
  }),
}));

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("the phone's queue on the server", () => {
  const owner = { userId: 88847, userType: "local" };
  /** Jobs of a queue nobody else reads: their owner has no account. */
  const crowd = 88848;
  const app = new Hono();
  registerCaptureRoutes(app);
  let token = "";
  let deviceId = 0;
  const mine = <T extends { userId: unknown; userType: unknown }>(table: T) => and(eq(table.userId as never, owner.userId), eq(table.userType as never, owner.userType));
  const post = (signals: unknown[]) =>
    app.request("/api/capture/v1/signals", { method: "POST", headers: { "content-type": "application/json", "x-capture-device": token }, body: JSON.stringify({ signals }) });
  const sms = (id: string, text: string, at = new Date(), more: object = {}) => ({ id, channel: "sms", sender: "CIB", title: "CIB", text, postedAt: at.toISOString(), ...more });
  const settle = async () => {
    for (let n = 0; n < 300; n++) {
      await drainCaptureModel(25);
      const jobs = await db.select().from(captureAiJobs).where(mine(captureAiJobs));
      if (jobs.every((job) => job.status === "done")) return jobs;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("jobs_not_finished");
  };
  const take = async (...signals: unknown[]) => {
    const results = await ingestSignals({ ...owner, deviceId }, { signals, lang: "ar" } as never);
    await settle();
    return results;
  };
  const ledger = () => db.select().from(expenses).where(mine(expenses)).orderBy(expenses.id);
  const events = () => db.select().from(captureEvents).where(mine(captureEvents)).orderBy(captureEvents.id);
  const setting = async (key: string, value: string | null) => {
    if (value === null) await db.delete(systemSettings).where(eq(systemSettings.key, key));
    else await db.insert(systemSettings).values({ key, value }).onDuplicateKeyUpdate({ set: { value } });
    invalidateSettingsCache();
  };
  const cleanUp = async () => {
    for (const table of [captureAiJobs, captureMarkers, captureSignals, captureEvents, captureUsage, captureConsents, captureDevices, inAppNotifications, userWallets, ledgerCommitmentJobs, expenseDailyRollups, expenses]) {
      await db.delete(table).where(mine(table as never));
    }
    await db.delete(captureAiJobs).where(eq(captureAiJobs.userId, crowd));
    await db.delete(localUsers).where(eq(localUsers.id, owner.userId));
  };

  beforeAll(async () => {
    await syncCaptureSeed();
    await invalidateCaptureCatalog();
  });
  beforeEach(async () => {
    await cleanUp();
    await db.insert(localUsers).values({ id: owner.userId, name: "Queue Test", phone: "+201000088847", password: "x" });
    await setting("capture_enabled", "true");
    await setting("capture_financial_version", "cashflow-v1");
    ({ token, deviceId } = await registerCaptureDevice(owner, { platform: "android", installationId: "install-queue-1" }));
    for (const scope of ["capture", "ai_reading"] as const) await setCaptureConsent(owner, scope, true, CAPTURE_CONSENT_TEXT_VERSION);
    model.calls = 0;
  });
  afterAll(async () => {
    await cleanUp();
    for (const key of ["capture_enabled", "capture_financial_version", "capture_monthly_limit_free"]) await setting(key, null);
  });

  it("records the good messages of a batch, cuts a long name, and refuses only the message that is not right, by its id", async () => {
    const response = await post([
      sms("signal-good-01", "تم خصم EGP 101.00 من بطاقتك رقم 1234 عند ZED MARKET."),
      sms("signal-long-02", "تم خصم EGP 102.00 من بطاقتك رقم 1234 عند BIM MARKET.", new Date(), { sender: `CIB ${"x".repeat(80)}`, title: "عنوان ".repeat(60) }),
      { ...sms("signal-bad-003", "تم خصم EGP 103.00"), postedAt: "yesterday" },
    ]);
    expect(response.status).toBe(200);
    expect((await response.json()).results).toMatchObject([
      { id: "signal-good-01", result: "queued" }, { id: "signal-long-02", result: "queued" }, { id: "signal-bad-003", result: "rejected", reason: "invalid_signal" },
    ]);
    await settle();
    expect((await ledger()).map((row) => row.amount)).toEqual(["101.00", "102.00"]);
  });

  it("takes a full batch of the longest Arabic messages", async () => {
    const long = (index: number) => `تم خصم EGP ${200 + index}.00 من بطاقتك رقم 1234 عند ZED MARKET. ${"شكرا لاستخدامك البطاقة ".repeat(100)}`.slice(0, 2000);
    const response = await post(Array.from({ length: 20 }, (_, index) => sms(`signal-size-${String(index).padStart(2, "0")}`, long(index), new Date(), { title: "ع".repeat(200) })));
    expect(response.status).toBe(200);
    expect((await response.json()).results).toHaveLength(20);
  });

  it("answers a past message sent again by an import with the payment it already is, and counts nothing", async () => {
    const text = "تم دفع EGP 120.00 من بطاقتك عند ZED MARKET.";
    const at = new Date(Date.now() - 3 * 86_400_000);
    await take(sms("signal-live-01", text, at));
    const [event] = await events();
    const [usage] = await db.select().from(captureUsage).where(mine(captureUsage));
    // The inbox gives the network's time; a messaging app that keeps none gives when the phone stored it, seconds later.
    expect(await take(sms("signal-again-1", text, at, { imported: true }), sms("signal-again-2", text, new Date(at.getTime() + 6_000), { imported: true })))
      .toMatchObject([{ result: "recorded", eventId: event.id, reason: "same_message" }, { result: "recorded", eventId: event.id, reason: "same_message" }]);
    expect(await events()).toHaveLength(1);
    expect((await db.select().from(captureUsage).where(mine(captureUsage)))[0].reserved).toBe(usage.reserved);
    expect(model.calls).toBe(1);
  });

  it("keeps two equal payments of an import apart, and brings neither back when it is run again", async () => {
    const text = "تم دفع EGP 50.00 من بطاقتك عند ZED MARKET.";
    const at = new Date(Math.floor(Date.now() / 1000) * 1000 - 3 * 86_400_000);
    const both = (run: number) => [sms(`signal-run${run}-a`, text, new Date(at.getTime() + 20_000), { imported: true }), sms(`signal-run${run}-b`, text, at, { imported: true })];
    await take(...both(1));
    expect(await events()).toHaveLength(2);
    await take(...both(2));
    expect(await events()).toHaveLength(2);
    // The same words on another day are another payment.
    await take(sms("signal-next-day", text, new Date(at.getTime() + 86_400_000 + 3_600_000), { imported: true }));
    expect(await events()).toHaveLength(3);
  });

  it("dates a late message by the day it states", async () => {
    const received = new Date();
    const day = businessDateKey(new Date(received.getTime() - 5 * 86_400_000));
    const written = day.split("-").reverse().join("-");
    await take(sms("signal-late-01", `تم خصم EGP 77.00 من بطاقتك رقم 1234 عند ZED MARKET يوم ${written} 14:05`, received));
    const [row] = await ledger();
    expect(row.date.toISOString()).toBe(parseBusinessInstant(`${day}T14:05`).toISOString());
    // The refund's message names the purchase's day, not its own.
    await take(sms("signal-refund-1", `تم استرداد EGP 77.00 على بطاقتك رقم 1234 عند ZED MARKET يوم ${written}`, received));
    expect(businessDateKey((await ledger())[1].date)).toBe(businessDateKey(received));
  });

  /** A Cairo clock time of a day [daysAgo], and that day as a bank writes it. */
  const clock = (daysAgo: number, time: string) => parseBusinessInstant(`${businessDateKey(new Date(Date.now() - daysAgo * 86_400_000))}T${time}`);
  const written = (daysAgo: number) => businessDateKey(new Date(Date.now() - daysAgo * 86_400_000)).split("-").reverse().join("-");
  const balances = async () => {
    const wallets = await db.select().from(userWallets).where(mine(userWallets));
    const now = await walletBalancesNow(owner, wallets);
    return wallets.map((wallet) => now.get(wallet.id)!.now);
  };
  const buy = (amount: string, end: string) => `تم خصم EGP ${amount} من بطاقة الخصم المباشر رقم 1234 عند ZED MARKET${end}`;

  it("takes the balance of the message that came last, though it states only the day before", async () => {
    await take(sms("signal-noon-01", buy("50.00", ". الرصيد EGP 1000.00"), clock(3, "15:00")));
    await take(sms("signal-night-1", buy("300.00", ` يوم ${written(3)}. الرصيد EGP 700.00`), clock(2, "00:03")));
    expect(await balances()).toEqual([700]);
    expect((await ledger()).map((row) => businessDateKey(row.date))).toEqual([businessDateKey(clock(3, "15:00")), businessDateKey(clock(3, "15:00"))]);
    // Two that state the same day: the last one received holds.
    await take(sms("signal-night-2", buy("100.00", ` يوم ${written(3)}. الرصيد EGP 600.00`), clock(2, "00:04")));
    expect(await balances()).toEqual([600]);
  });

  it("subtracts a late payment that states no balance, and gives it back when it is deleted", async () => {
    await take(sms("signal-base-01", buy("50.00", ". الرصيد EGP 1000.00"), clock(3, "15:00")));
    await take(sms("signal-plain-1", buy("300.00", ` يوم ${written(3)}`), clock(2, "00:03")));
    expect(await balances()).toEqual([700]);
    // Older than the balance by the day it states, yet received after the message that gave it.
    await take(sms("signal-plain-2", buy("40.00", ` يوم ${written(4)} 14:05`), clock(2, "00:05")));
    expect(await balances()).toEqual([660]);
    await deleteLedgerEntry(owner, (await ledger())[2].id);
    expect(await balances()).toEqual([700]);
    await take(sms("signal-next-01", buy("60.00", ". الرصيد EGP 640.00"), clock(1, "10:00")));
    expect(await balances()).toEqual([640]);
  });

  it("does not subtract a late payment from a balance the person typed after its day", async () => {
    await take(sms("signal-first-9", buy("50.00", ". الرصيد EGP 1000.00"), clock(6, "15:00")));
    await db.update(userWallets).set({ balance: "500.00", balanceSource: "manual", balanceObservedAt: clock(3, "12:00") }).where(mine(userWallets));
    await take(sms("signal-late-09", buy("300.00", ` يوم ${written(5)}`), clock(2, "10:00")));
    expect(await balances()).toEqual([500]);
  });

  it("subtracts a late payment whose account the person names afterwards", async () => {
    // Two cards of one bank, and a message that names neither.
    for (const [lastFourDigits, balance] of [["1234", "1000.00"], ["5678", "400.00"]]) {
      await db.insert(userWallets).values({ ...owner, name: `CIB ${lastFourDigits}`, provider: "CIB", captureSourceSlug: "cib", lastFourDigits, balance, balanceObservedAt: clock(2, "00:01"), balanceSource: "bank_message" });
    }
    await take(sms("signal-two-003", `تم خصم EGP 300.00 عند ZED MARKET يوم ${written(3)}`, clock(2, "00:03")));
    const [row] = await ledger();
    expect(row.walletId).toBeNull();
    expect((await balances()).sort()).toEqual([1000, 400]);
    const [card] = await db.select().from(userWallets).where(and(mine(userWallets), eq(userWallets.lastFourDigits, "1234")));
    await updateLedgerEntry(owner, row.id, { walletId: card.id });
    expect((await balances()).sort()).toEqual([400, 700]);
  });

  it("dates a card's payment by its receipt, since its message may name the due date", async () => {
    const received = clock(1, "10:00");
    await take(sms("signal-card-01", `تم سداد EGP 2000.00 لبطاقتك الائتمانية رقم 1234، تاريخ الاستحقاق ${written(6)}`, received));
    expect((await ledger())[0].date.toISOString()).toBe(received.toISOString());
  });

  it("joins a fee told apart to its late payment, whichever arrives first", async () => {
    const pay = (reference: string) => buy("100.00", ` يوم ${written(5)}. شامل رسوم EGP 5.00 رقم مرجعي ${reference}`);
    const fee = (reference: string) => `رسوم EGP 5.00 من بطاقتك رقم 1234 رقم مرجعي ${reference}`;
    const at = Date.now() - 60_000;
    await take(sms("signal-paid-01", pay("812345678901"), new Date(at)));
    await take(sms("signal-fee-001", fee("812345678901"), new Date(at + 1000)));
    expect((await ledger()).map((row) => row.amount).sort()).toEqual(["5.00", "95.00"]);
    await take(sms("signal-fee-002", fee("899945678902"), new Date(at + 20_000)));
    await take(sms("signal-paid-02", pay("899945678902"), new Date(at + 21_000)));
    const rows = await ledger();
    expect(rows.map((row) => row.amount).sort()).toEqual(["5.00", "5.00", "95.00", "95.00"]);
    // The fee is of its payment's day, in the daily totals too.
    expect(new Set(rows.map((row) => businessDateKey(row.date)))).toEqual(new Set([businessDateKey(clock(5, "12:00"))]));
    const totals = await db.select().from(expenseDailyRollups).where(mine(expenseDailyRollups));
    expect(new Set(totals.filter((day) => Number(day.expense) !== 0).map((day) => day.day))).toEqual(new Set([businessDateKey(clock(5, "12:00"))]));
  });

  it("asks about a move between two accounts received minutes apart around midnight", async () => {
    await take(sms("signal-in-0001", "تحويل وارد EGP 2000.00 الى حسابك رقم 5678 من Mona Adel", clock(3, "23:58"), { sender: "NBE", title: "NBE" }));
    await take(sms("signal-out-001", `تم تحويل EGP 2000.00 من حسابك رقم 1234 الى Mona Adel يوم ${written(3)}`, clock(2, "00:03")));
    const rows = await ledger();
    expect(rows).toHaveLength(2);
    expect(rows.map((row) => (row.parsedMetadata as { capture: { details: { ownPairPending?: boolean } } }).capture.details.ownPairPending)).toEqual([true, true]);
  });

  it("holds every payment over the month's limit, however many", async () => {
    await setting("capture_monthly_limit_free", "1");
    await take(sms("signal-first-1", "تم خصم EGP 10.00 من بطاقتك رقم 1234 عند ZED MARKET."), sms("signal-held-01", "تم خصم EGP 11.00 من بطاقتك رقم 1234 عند BIM MARKET."));
    const held = (await events()).find((event) => event.status === "held")!;
    const copy = { ...held, id: undefined };
    await db.insert(captureEvents).values(Array.from({ length: 204 }, () => copy));
    await take(sms("signal-held-02", "تم خصم EGP 9999.00 من بطاقتك رقم 1234 عند LAPTOP SHOP."));
    expect((await events()).filter((event) => event.status === "held" && Number(event.amount) === 9999)).toHaveLength(1);
    expect((await captureUsageOf(owner, "free")).held).toBe(206);
    // Pro takes them all back, a part at a time as the app and the phone ask.
    await db.update(localUsers).set({ plan: "pro" }).where(eq(localUsers.id, owner.userId));
    await captureUsageOf(owner, "pro");
    expect((await captureUsageOf(owner, "pro")).held).toBe(0);
  }, 60_000);

  it("gives two readers two jobs while a long queue waits, reading one row each", async () => {
    const past = new Date(Date.now() - 3_600_000);
    for (let part = 0; part < 10; part++) {
      await db.insert(captureAiJobs).values(Array.from({ length: 500 }, (_, index) => ({ userId: crowd, userType: "local", deviceId: 1, signalId: 1_900_000_000 + part * 500 + index, nextAt: new Date(past.getTime() + (part * 500 + index) * 100) })));
    }
    const expired = { userId: crowd, userType: "local", deviceId: 1, signalId: 1_899_999_999, status: "running", attempts: 1, nextAt: new Date(past.getTime() - 3_600_000), leaseUntil: past };
    await db.insert(captureAiJobs).values(expired);
    await db.execute(sql`ANALYZE TABLE capture_ai_jobs`);
    await db.transaction(async (first) => {
      const locked = async () => {
        const [rows] = await first.execute(sql`SELECT COUNT(*) AS n FROM performance_schema.data_locks WHERE OBJECT_SCHEMA = DATABASE() AND LOCK_TYPE = 'RECORD'`).catch(() => [[{ n: null }]]);
        return (rows as unknown as Array<{ n: number | null }>)[0].n;
      };
      const taken = await takeDueJob(first, new Date());
      // One left behind by a process that stopped goes before the queue.
      expect(taken?.signalId).toBe(expired.signalId);
      const next = await takeDueJob(first, new Date());
      const locks = await locked();
      if (locks !== null) expect(Number(locks)).toBeLessThan(20);
      await db.transaction(async (second) => {
        const other = await takeDueJob(second, new Date());
        expect(other).not.toBeNull();
        expect(new Set([taken!.id, next!.id, other!.id]).size).toBe(3);
      });
    });
  });
});
