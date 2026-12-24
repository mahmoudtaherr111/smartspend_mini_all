/**
 * Capture from a phone to the ledger through the one path of decision 0049, on real MySQL: the phone's signal, the
 * durable model job, the checks, matching, recording, the user's answers and the admin's tools. The model is a stub
 * that reads these invented messages (the repository is public); everything after it is production code.
 */
import { and, eq, inArray } from "drizzle-orm";
import { readFileSync } from "node:fs";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cashflowSettlements, commitmentHints, commitmentQuestions, scheduledCashflows, ledgerCommitmentJobs, captureAiDays, captureAiJobs, captureAiReservations, captureConsents, captureMarkers, inAppNotifications, captureDevices, captureDropDays, captureEvents, captureMemory, captureQuestions, captureSignals, captureUsage, captureUserPairs, expenseDailyRollups, expenses, localUsers, systemSettings, userWallets } from "../db/schema";
import { db } from "../api/queries/connection";
import { commitmentsRouter } from "../api/commitments-router";
import { businessDateKey } from "../api/lib/app-time";
import { sweepLedgerCommitmentJobs } from "../api/services/coach/reminders";
import { TAXONOMY_VERSION } from "../contracts/taxonomy";
import { registerCaptureRoutes } from "../api/capture-v1-routes";
import { captureRouter } from "../api/capture-router";
import { walletRouter } from "../api/wallet-router";
import { invalidateCaptureCatalog, syncCaptureSeed } from "../api/lib/capture/catalog";
import { CAPTURE_CONSENT_TEXT_VERSION, setCaptureConsent } from "../api/lib/capture/consent";
import { registerCaptureDevice, resolveCaptureDevice, revokeCaptureDevice } from "../api/lib/capture/devices";
import { invalidateSettingsCache, getSystemSettings } from "../api/lib/settings-cache";
import { createLedgerEntry, deleteLedgerEntry, updateLedgerEntry } from "../api/services/ledger-writer";
import { bringWithinDay, drainCaptureModel, nudgeCaptureJobs, readGivenUpAgain, readSignalNow } from "../api/lib/capture/ai-queue";
import { autoPolicyOf, ingestSignals, releaseHeldEvents } from "../api/lib/capture/intake";
import { runSilentDevices } from "../api/lib/capture/care";
import { applyBulkUndo, captureFunnel, captureTimeline, checkCaptureBudget, checkModelQueue, notifyAdmins, previewBulkUndo, resumeSource, runCaptureBreaker } from "../api/lib/capture/operations";
import { ledgerEntryWithPurpose } from "../api/services/ledger-bundles";
import { stateDel } from "../api/lib/redis-client";
import { checkCaptureReply, labelAmounts, proposeCapturePosting, type CaptureModelReply } from "../api/lib/capture/model-contract";
import { readCaptureWithModel } from "../api/lib/capture/model-reader";
import { simulateCaptureMessage } from "../api/lib/capture/simulator";

// The model, answered here from the invented messages' own shape: no network.
const model = vi.hoisted(() => ({ fail: 0, calls: 0, delay: 0 }));
function stubReply(text: string): CaptureModelReply {
  const { amounts } = labelAmounts(text);
  const base: CaptureModelReply = { status: "completed", kind: "purchase", direction: "out", amount: amounts[0]?.label ?? null, amountEgp: null, fee: null, feeIncluded: null,
    balance: null, party: null, partyType: "merchant", method: "card", category: null, subcategory: null, recurring: false };
  if (/رمز|OTP|code/i.test(text) && !/خصم/.test(text)) return { ...base, status: "not_transaction", kind: "other", amount: null, direction: null };
  if (/available balance on/i.test(text)) return { ...base, status: "not_transaction", kind: "other", amount: null, direction: null, balance: amounts[0]?.label ?? null };
  const party = /(?:عند|at|من) ([A-Z][A-Z0-9 ]+?)(?: المتاح| إلى|\.|$)/u.exec(text)?.[1] ?? null;
  const balance = /المتاح|balance/i.test(text) && amounts.length > 1 ? amounts[amounts.length - 1].label : null;
  const egp = amounts.find((item) => item.currency === "EGP" && amounts[0].currency !== "EGP" && amounts[0].currency !== null);
  if (/سحب/.test(text)) return { ...base, kind: "cash_withdrawal", direction: "out", method: "atm", partyType: "unknown", party: null, balance };
  if (/استرداد|refund/i.test(text)) return { ...base, kind: "refund", direction: "in", party, balance };
  if (/إلغاء|reversal|reversed/i.test(text)) return { ...base, kind: "reversal", direction: "in", party, balance };
  if (/تحويل/.test(text) && /إلى/.test(text) && !/استلام/.test(text)) {
    return { ...base, kind: "transfer", direction: "out", partyType: "person", method: "transfer", party: /إلى ([A-Z][A-Za-z ]+?)(?:\.|$)/u.exec(text)?.[1] ?? null,
      ...(/المعرّف/.test(text) ? { ownAccount: null } : {}) };
  }
  if (/^حوالة/.test(text)) return { ...base, kind: "transfer", direction: null, partyType: "unknown", method: "bank_transfer" };
  if (/استلام/.test(text)) {
    return { ...base, kind: "transfer", direction: "in", partyType: "person", method: "transfer", party: /من ([A-Z][A-Za-z ]+?)(?:\.|$)/u.exec(text)?.[1] ?? null };
  }
  return { ...base, party, balance, amountEgp: egp?.label ?? null };
}
const pushed: unknown[] = [];
vi.mock("../api/notification-engine", async (original) => ({
  ...(await original<typeof import("../api/notification-engine")>()),
  sendPushToUser: vi.fn(async (_id: number, _type: string, item: unknown) => void pushed.push(item)),
}));
vi.mock("../api/lib/capture/model-reader", async (original) => ({
  ...(await original<typeof import("../api/lib/capture/model-reader")>()),
  readCaptureWithModel: vi.fn(async (text: { text: string }) => {
    model.calls++;
    if (model.delay > 0) await new Promise((resolve) => setTimeout(resolve, model.delay));
    if (model.fail > 0) { model.fail--; return { outcome: "failed" }; }
    const labelled = labelAmounts(text.text);
    const check = checkCaptureReply(stubReply(text.text), labelled);
    if (!check.ok) return { outcome: "invalid_reply" };
    return { outcome: "read", check, proposal: proposeCapturePosting(check), model: "stub-model", provider: "stub" };
  }),
}));

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("capture from a phone to the ledger", () => {
  const owner = { userId: 88821, userType: "local" };
  const app = new Hono();
  registerCaptureRoutes(app);
  const caller = captureRouter.createCaller({ user: { id: owner.userId, type: "local", role: "user", plan: "free", name: "Capture Test" } } as never);
  const CIB_APP = "com.cibeg.ddc1.digitalbanking.live";
  let token = "";
  let deviceId = 0;
  const mine = <T extends { userId: unknown; userType: unknown }>(table: T, userType = "local") =>
    and(eq(table.userId as never, owner.userId), eq(table.userType as never, userType));

  const post = (path: string, body: unknown, deviceToken = token) =>
    app.request(path, { method: "POST", headers: { "content-type": "application/json", "x-capture-device": deviceToken }, body: JSON.stringify(body) });
  const purchase = (id: string, amount = "450.00", merchant = "CARREFOUR MAADI") => ({
    id, channel: "notification", app: CIB_APP,
    text: `تم خصم EGP ${amount} من بطاقتك رقم 1234 عند ${merchant} المتاح EGP 4,500.75`, postedAt: new Date().toISOString(),
  });
  const sms = (id: string, text: string, sender = "CIB") => ({ id, channel: "sms", app: "com.google.android.apps.messaging", sender, text, postedAt: new Date().toISOString() });
  /** Lets the worker read every due job; returns the jobs. */
  const settle = async () => {
    for (let n = 0; n < 300; n++) {
      await drainCaptureModel(25);
      const jobs = await db.select().from(captureAiJobs).where(mine(captureAiJobs));
      if (jobs.every((job) => job.status === "done" || (job.status === "queued" && job.nextAt.getTime() > Date.now() + 1000))) return jobs;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("jobs_not_finished");
  };
  /** Sends, lets the worker read every job, and returns the phone's answers and the finished jobs. */
  const send = async (...signals: unknown[]) => {
    const response = await post("/api/capture/v1/signals", { signals });
    expect(response.status).toBe(200);
    const body = await response.json();
    for (let n = 0; n < 300; n++) {
      await drainCaptureModel(25);
      const jobs = await db.select().from(captureAiJobs).where(mine(captureAiJobs));
      if (jobs.every((job) => job.status === "done" || (job.status === "queued" && job.nextAt.getTime() > Date.now() + 1000))) return { results: body.results, jobs };
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("jobs_not_finished");
  };
  const ledger = () => db.select().from(expenses).where(mine(expenses));
  const events = () => db.select().from(captureEvents).where(mine(captureEvents));
  const setting = async (key: string, value: string) => {
    await db.insert(systemSettings).values({ key, value }).onDuplicateKeyUpdate({ set: { value } });
    invalidateSettingsCache();
  };
  const clearSetting = async (key: string) => {
    await db.delete(systemSettings).where(eq(systemSettings.key, key));
    invalidateSettingsCache();
  };
  const cleanUp = async () => {
    for (const userType of ["local", "oauth"]) {
      for (const table of [captureAiJobs, captureMarkers, inAppNotifications, captureSignals, captureEvents, captureQuestions, userWallets, captureUsage, captureMemory,
        captureUserPairs, captureConsents, captureDevices, cashflowSettlements, commitmentHints, commitmentQuestions, scheduledCashflows, ledgerCommitmentJobs, expenseDailyRollups, expenses]) await db.delete(table).where(mine(table as never, userType));
    }
    await db.delete(localUsers).where(eq(localUsers.id, owner.userId));
  };

  beforeAll(async () => {
    await syncCaptureSeed();
    await invalidateCaptureCatalog();
  });
  beforeEach(async () => {
    await cleanUp();
    await db.insert(localUsers).values({ id: owner.userId, name: "Capture Test", phone: "+201000088821", password: "x" });
    await setting("capture_enabled", "true");
    await setting("capture_financial_version", "cashflow-v1");
    ({ token, deviceId } = await registerCaptureDevice(owner, { platform: "android", installationId: "install-0001" }));
    for (const scope of ["capture", "ai_reading"] as const) await setCaptureConsent(owner, scope, true, CAPTURE_CONSENT_TEXT_VERSION);
    model.fail = 0; model.calls = 0; model.delay = 0;
  });
  afterAll(async () => {
    await cleanUp();
    for (const key of ["capture_monthly_limit_free", "capture_daily_question_notices", "capture_paused_sources", "capture_beta_users", "capture_daily_signal_limit",
      "capture_enabled", "capture_financial_version"]) await clearSetting(key);
  });

  it("records a purchase on its own from any bank, stores nothing for a code, and keeps one row for a retried signal", async () => {
    const otp = { ...purchase("signal-otp-01"), text: "رمز التحقق 482913 لعملية شراء بمبلغ 500 جنيه. لا تشاركه مع أي حد" };
    const first = await send(purchase("signal-buy-01"), otp);
    expect(first.results[0]).toMatchObject({ id: "signal-buy-01", result: "queued" });
    expect(first.results[1]).toMatchObject({ id: "signal-otp-01", result: "ignored", reason: "otp" });
    const [row] = await ledger();
    expect(row).toMatchObject({ source: "sms", type: "expense", category: "متنوعات", rawText: null });
    expect(Number(row.amount)).toBe(450);
    expect(row.description).toBe("شراء · CARREFOUR MAADI · البنك التجاري الدولي");
    expect(row.description).not.toContain("1234");

    const retry = await send(purchase("signal-buy-01"));
    expect(retry.results[0]).toMatchObject({ result: "recorded" });
    expect(await ledger()).toHaveLength(1);
    const rows = await db.select().from(captureSignals).where(mine(captureSignals));
    expect(rows).toHaveLength(1);
    expect(rows[0].textRedacted).not.toContain("1234");
    expect(model.calls).toBe(1);

    // A bank the catalog has never heard of is read and recorded the same way.
    await send(sms("signal-new-bank", "تم خصم 99 جنيه من بطاقتك رقم 9911 عند NEW SHOP", "NEWBANK"));
    expect(await ledger()).toHaveLength(2);
  });

  it("answers a message sent alone with what became of it, and does not hand its notice out twice", async () => {
    const response = await post("/api/capture/v1/signals", { signals: [purchase("signal-inline-01")] });
    const [result] = (await response.json()).results;
    expect(result).toMatchObject({ id: "signal-inline-01", result: "recorded", outcome: { state: "recorded" }, notice: { title: expect.any(String), body: expect.any(String) } });
    expect(await ledger()).toHaveLength(1);
    const notices = await (await app.request("/api/capture/v1/notices", { headers: { "x-capture-device": token } })).json();
    expect(notices).toMatchObject({ notices: [], pending: 0 });
  });

  it("says in the answer's notice which commitment a payment counted for", async () => {
    await setting("feature_commitment_capture_link_free", "true");
    try {
      const commitments = commitmentsRouter.createCaller({ user: { id: owner.userId, type: "local", role: "user", plan: "free" } } as never);
      await commitments.create({ shape: "recurring", kind: "subscription", title: "NILE MONTHLY", startDay: businessDateKey(), amount: 450 });
      const [result] = (await (await post("/api/capture/v1/signals", { signals: [purchase("signal-linked-01", "450.00", "NILE MONTHLY")] })).json()).results;
      expect(result.notice.body).toContain("اتحسبت على NILE MONTHLY");
    } finally {
      await clearSetting("feature_commitment_capture_link_free");
    }
  });

  it("gives the second run of the iPhone's automations on one SMS the first one's answer, with no second reading", async () => {
    const shortcut = (id: string) => ({ id, channel: "shortcut", sender: "CIB", text: "تم خصم 120 جنيه من بطاقتك رقم 1234 عند UBER EGYPT", postedAt: new Date().toISOString() });
    const [first] = (await (await post("/api/capture/v1/signals", { signals: [shortcut("signal-twin-01")] })).json()).results;
    expect(first).toMatchObject({ result: "recorded", outcome: { state: "recorded" } });
    const [second] = (await (await post("/api/capture/v1/signals", { signals: [shortcut("signal-twin-02")] })).json()).results;
    expect(second).toMatchObject({ id: "signal-twin-02", result: "recorded", reason: "same_message", outcome: { state: "nothing", reason: "same_message" } });
    expect(second.notice).toBeUndefined();
    expect(await ledger()).toHaveLength(1);
    expect(model.calls).toBe(1);
  });

  it("does not count a wait that is not the model's against the message, and the person opening the app brings it forward", async () => {
    await setting("capture_financial_version", "");
    const [result] = (await (await post("/api/capture/v1/signals", { signals: [purchase("signal-upgrade-01")] })).json()).results;
    expect(result).toMatchObject({ result: "queued", outcome: { state: "delayed", reason: "server_upgrade" } });
    const [job] = await db.select().from(captureAiJobs).where(mine(captureAiJobs));
    expect(job).toMatchObject({ status: "queued", outcome: "financial_upgrade", attempts: 0 });
    expect(job.nextAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
    expect(await caller.activity()).toMatchObject([{ state: "delayed", reason: "server_upgrade" }]);

    await setting("capture_financial_version", "cashflow-v1");
    expect(await nudgeCaptureJobs(owner)).toBe(0); // the activity call above already used this minute's nudge
    await db.update(captureAiJobs).set({ nextAt: new Date(Date.now() - 1000) }).where(mine(captureAiJobs));
    await settle();
    expect(await ledger()).toHaveLength(1);
    expect(model.calls).toBe(1);
  });

  it("answers 'reading' when the model is slow, and the reading still finishes", async () => {
    const device = (await resolveCaptureDevice(token))!;
    const [queued] = await ingestSignals(device, { signals: [purchase("signal-slow-01")], lang: "ar" } as never);
    expect(queued.result).toBe("queued");
    model.delay = 300;
    expect(await readSignalNow(device, "signal-slow-01", 20)).toMatchObject({ result: "queued", outcome: { state: "reading" } });
    for (let n = 0; n < 100 && (await ledger()).length === 0; n++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await ledger()).toHaveLength(1);
    // The phone that did not hear the result fetches its notice later.
    const notices = await (await app.request("/api/capture/v1/notices", { headers: { "x-capture-device": token } })).json();
    expect(notices.notices).toHaveLength(1);
  });

  it("queues durably, refuses a changed text under the same id, and erases the work when the consent is taken back", async () => {
    await setting("capture_enabled", "false");
    const input = purchase("signal-durable");
    // Switched off: the phone is told so and nothing is kept.
    expect((await post("/api/capture/v1/signals", { signals: [input] })).status).toBe(503);
    await setting("capture_enabled", "true");
    // The ledger's cutover not done yet: the job waits instead of being read.
    await setting("capture_financial_version", "");
    const first = await (await post("/api/capture/v1/signals", { signals: [input] })).json();
    expect(first.results[0].result).toBe("queued");
    const conflict = await (await post("/api/capture/v1/signals", { signals: [{ ...input, text: input.text.replace("450.00", "999.00") }] })).json();
    expect(conflict.results[0]).toMatchObject({ result: "rejected", reason: "conflict" });
    const [signal] = await db.select().from(captureSignals).where(mine(captureSignals));
    expect(signal.reading).toMatchObject({ modelRead: { envelope: expect.stringMatching(/^cv1:/) } });
    await settle();
    expect(await db.select().from(captureAiJobs).where(mine(captureAiJobs))).toMatchObject([{ status: "queued", outcome: "financial_upgrade" }]);
    await setting("capture_financial_version", "cashflow-v1");
    await setCaptureConsent(owner, "ai_reading", false, CAPTURE_CONSENT_TEXT_VERSION);
    await db.update(captureAiJobs).set({ nextAt: new Date(Date.now() - 1000) }).where(mine(captureAiJobs));
    await settle();
    expect(await db.select().from(captureAiJobs).where(mine(captureAiJobs))).toHaveLength(0);
    expect(await db.select().from(captureSignals).where(mine(captureSignals))).toHaveLength(0);
    expect(await ledger()).toHaveLength(0);
  });

  it("keeps a message while the model is down and records it once the model answers", async () => {
    model.fail = 1;
    const { jobs } = await send(purchase("signal-outage"));
    expect(jobs[0]).toMatchObject({ status: "queued", outcome: "failed" });
    expect(await ledger()).toHaveLength(0);
    await db.update(captureAiJobs).set({ nextAt: new Date(Date.now() - 1000) }).where(mine(captureAiJobs));
    await settle();
    expect(await ledger()).toHaveLength(1);
  });

  it("keeps trying for as long as the message is kept, says who sent one that was given up, and reads it again when asked", async () => {
    const aged = (days: number) => db.update(captureAiJobs).set({ createdAt: new Date(Date.now() - days * 86_400_000), nextAt: new Date(Date.now() - 1000) }).where(mine(captureAiJobs));
    model.fail = 1;
    await send(purchase("signal-key-expired"));
    // The key is renewed days later, after more failures.
    model.fail = 1;
    await aged(5);
    expect(await settle()).toMatchObject([{ status: "queued", outcome: "failed" }]);
    model.fail = 1;
    await aged(29);
    expect(await settle()).toMatchObject([{ status: "done", outcome: "expired_failed" }]);
    expect(await caller.activity()).toMatchObject([{ state: "failed", reason: "expired", source: "cib", sourceName: { ar: "البنك التجاري الدولي" } }]);
    expect(await ledger()).toHaveLength(0);
    expect(await readGivenUpAgain()).toBeGreaterThanOrEqual(1);
    await settle();
    expect(await ledger()).toMatchObject([{ amount: "450.00" }]);
    expect(await readGivenUpAgain()).toBe(0);
  });

  it("asks whether a message read again repeats what the person typed after it was given up", async () => {
    const old = new Date(Date.now() - 25 * 86_400_000);
    model.fail = 1;
    await send({ ...purchase("signal-typed-since", "328.00"), postedAt: old.toISOString() });
    await db.update(captureAiJobs).set({ status: "done", outcome: "expired_failed" }).where(mine(captureAiJobs));
    // Another payment of the same amount days before the message was given up is not what they typed.
    await createLedgerEntry(owner, { type: "expense", amount: 328, category: "متنوعات", description: "قبلها", source: "manual", date: new Date(Date.now() - 10 * 86_400_000) });
    const { id } = await createLedgerEntry(owner, { type: "expense", amount: 328, category: "بقالة وتموين", description: "كارفور", source: "manual", date: new Date() });
    expect(await readGivenUpAgain()).toBeGreaterThanOrEqual(1);
    await settle();
    const asked = (await ledger()).filter((row) => ledgerEntryWithPurpose(row).needsSameCheck);
    expect(asked).toHaveLength(2);
    expect(asked.map((row) => row.id)).toContain(id);
    expect(await caller.answerSamePayment({ expenseId: id!, same: true })).toMatchObject({ result: "merged" });
    expect(await ledger()).toHaveLength(2);
  });

  it("keeps a waiting message while the person has not answered a new consent text, reads it after their yes, and erases it after a no", async () => {
    model.fail = 1;
    await send(purchase("signal-new-text", "640.00"));
    const due = () => db.update(captureAiJobs).set({ nextAt: new Date(Date.now() - 1000) }).where(mine(captureAiJobs));
    await db.update(captureConsents).set({ textVersion: "2026-01-01" }).where(mine(captureConsents));
    await due();
    expect(await settle()).toMatchObject([{ status: "queued", outcome: "consent" }]);
    expect(await caller.activity()).toMatchObject([{ state: "delayed", reason: "needs_consent" }]);
    expect(model.calls).toBe(1);
    for (const scope of ["capture", "ai_reading"] as const) await caller.setConsent({ scope, granted: true, textVersion: CAPTURE_CONSENT_TEXT_VERSION });
    await settle();
    expect(await ledger()).toMatchObject([{ amount: "640.00" }]);

    model.fail = 1;
    await send(purchase("signal-new-text-no", "641.00"));
    await db.update(captureConsents).set({ textVersion: "2026-01-01" }).where(mine(captureConsents));
    await setCaptureConsent(owner, "ai_reading", false, CAPTURE_CONSENT_TEXT_VERSION);
    await due();
    await settle();
    expect(await ledger()).toHaveLength(1);
    expect(await db.select().from(captureSignals).where(and(mine(captureSignals), eq(captureSignals.clientSignalId, "signal-new-text-no")))).toHaveLength(0);
  });

  it("brings messages waiting for tomorrow forward once the person's day has room, and no more of them than it has", async () => {
    model.fail = 3;
    await send(purchase("signal-share-01", "11.00", "SHOP A"), purchase("signal-share-02", "12.00", "SHOP B"), { ...purchase("signal-share-03", "13.00", "SHOP C"), imported: true });
    // The reader is told which message it is and whether an import brought it: the two are counted apart.
    const asked = vi.mocked(readCaptureWithModel).mock.calls.slice(-3).map(([, user]) => user);
    expect(asked.map((user) => user.imported).sort()).toEqual([false, false, true]);
    expect(new Set(asked.map((user) => user.signalId)).size).toBe(3);
    const tomorrow = () => db.update(captureAiJobs).set({ outcome: "daily_share", nextAt: new Date(Date.now() + 3600_000) }).where(and(mine(captureAiJobs), eq(captureAiJobs.status, "queued")));
    await tomorrow();
    const day = businessDateKey();
    await db.insert(captureAiReservations).values(Array.from({ length: 40 }, (_, n) => ({ id: `share-${n}`, ...owner, day, period: day.slice(0, 7), tokens: 10, costUsd: "0", status: "settled", signalId: n + 1, leaseUntil: new Date() })));
    const read = async () => { await bringWithinDay(owner, new Date()); await settle(); return (await ledger()).map((row) => Number(row.amount)).sort(); };
    try {
      // Today's live messages are used up; the import of past ones has its own count.
      expect(await read()).toEqual([13]);
      await setting("capture_ai_daily_reads_free", "41");
      expect(await read()).toEqual([12, 13]);
      // The other one still waits: the stub reads without a reservation, so the day still holds 40.
      await db.update(localUsers).set({ plan: "pro" }).where(eq(localUsers.id, owner.userId));
      expect(await read()).toEqual([11, 12, 13]);
    } finally {
      await clearSetting("capture_ai_daily_reads_free");
      await db.delete(captureAiReservations).where(mine(captureAiReservations));
    }
  });

  it("records once for a payment that arrives as the bank's SMS and its app's notification", async () => {
    const text = "تم خصم EGP 450.00 من بطاقتك رقم 1234 عند CARREFOUR MAADI المتاح EGP 4,500.75";
    await send(sms("signal-sms-01", text));
    await send(purchase("signal-app-01"));
    expect(await events()).toHaveLength(1);
    expect(await ledger()).toHaveLength(1);
  });

  it("keeps two payments apart whatever long number, date or hotline both messages carry", async () => {
    const pairs = [
      ["تم تحويل 500 جنيه في 22-12-2026 14:05 إلى Ahmed", "تم تحويل 500 جنيه في 22-12-2026 14:40 إلى Mona"],
      ["تم خصم 100 جنيه عند METRO. للاستفسار 0225772000", "تم خصم 100 جنيه عند METRO. للاستفسار 0225772000"],
      ["تم تحويل 700 جنيه من حساب 1234567890 إلى Ahmed", "تم تحويل 700 جنيه من حساب 1234567890 إلى Mona"],
      ["Purchase EGP 60 on 2026-12-22 14:05 at CILANTRO", "Purchase EGP 60 on 2026-12-22 14:50 at CILANTRO"],
      ["رقم مرجعي 990470670167 بتاريخ 22-12-2026 14:05 تم تحويل 1000 جم إلى Ahmed", "رقم مرجعي 973060217553 بتاريخ 22-12-2026 14:35 تم تحويل 1000 جم إلى Mona"],
    ];
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    for (const [index, [first, second]] of pairs.entries()) {
      await send({ ...sms(`signal-two-${index}a`, first), postedAt: ago(45) }, { ...sms(`signal-two-${index}b`, second), postedAt: ago(5) });
      expect(await ledger()).toHaveLength((index + 1) * 2);
    }
    // The same reference again is the same payment.
    await send({ ...sms("signal-two-again", `${pairs[4][1]}.`), postedAt: ago(1) });
    expect(await ledger()).toHaveLength(pairs.length * 2);
  });

  it("records a payment that warns about its secrets, drops a code, and counts the drop for its bank", async () => {
    await db.delete(captureDropDays);
    await send(sms("signal-warn-01", "تم خصم 350.00 جنيه عند METRO. للاستفسار اتصل 19666. لا تشارك بياناتك مع أحد"));
    expect(await ledger()).toHaveLength(1);
    for (const n of [1, 2]) {
      const { results } = await send(sms(`signal-code-${n}`, `482913 is your code for a purchase of EGP 500 at NOON ${n}`));
      expect(results[0]).toMatchObject({ result: "ignored", reason: "otp" });
    }
    expect((await captureFunnel(1)).drops).toEqual([{ sourceSlug: "cib", reason: "otp", drops: 2 }]);
    expect(await db.select().from(captureSignals).where(mine(captureSignals))).toHaveLength(1);
  });

  it("records one row for a transfer InstaPay and the bank both announce, on the account the bank names", async () => {
    await send(purchase("signal-net-00", "10.00", "SHOP A"));
    await send(sms("signal-net-01", "تم تحويل 500 جم إلى Mona Adel.", "InstaPay"));
    await send(sms("signal-net-02", "تم تحويل 500 جم من حساب رقم 87654321 إلى Mona Adel.", "NBE"));
    let transfers = (await ledger()).filter((row) => Number(row.amount) === 500);
    expect(transfers).toHaveLength(1);
    const [account] = await db.select().from(userWallets).where(and(mine(userWallets), eq(userWallets.captureSourceSlug, "nbe")));
    expect(transfers[0].walletId).toBe(account.id);
    // The notice of the first message survives the move.
    expect((await db.select().from(captureAiJobs).where(mine(captureAiJobs))).filter((job) => job.notice)).toHaveLength(2);
    // Another transfer of the same amount to the same person, announced twice again, is a second payment.
    await send(sms("signal-net-03", "تم تحويل 500 جم إلى Mona Adel. شكرا", "InstaPay"), sms("signal-net-04", "تم تحويل 500 جم من حساب رقم 87654321 إلى Mona Adel. شكرا", "NBE"));
    transfers = (await ledger()).filter((row) => Number(row.amount) === 500);
    expect(transfers).toHaveLength(2);
    // Nothing to prove it: it waits for the person and is not counted.
    await send(sms("signal-net-05", "تم تحويل 640 جم من حساب رقم 87654321 بنجاح إلى فرد", "NBE"), sms("signal-net-06", "تم تحويل 640 جم إلى Omar Said.", "InstaPay"));
    expect((await ledger()).filter((row) => Number(row.amount) === 640)).toHaveLength(1);
    expect(await caller.pending()).toEqual([expect.objectContaining({ possibleDuplicate: true })]);
  });

  it("asks when the bank folds InstaPay's fee into its amount and names no person", async () => {
    await send(sms("signal-fee-01", "تم تحويل 500 جم إلى Mona Adel.", "InstaPay"));
    await send(sms("signal-fee-02", "تم تحويل 500.50 جم من حساب رقم 87654321 بنجاح إلى فرد", "NBE"));
    expect((await ledger()).map((row) => Number(row.amount))).toEqual([500]);
    expect(await caller.pending()).toEqual([expect.objectContaining({ possibleDuplicate: true })]);
  });

  it("asks about a Fawry payment the card's bank announces with Fawry as the shop", async () => {
    await send(sms("signal-fawry-01", "تم خصم EGP 500.00 من بطاقتك رقم 1234 عند FAWRY.", "NBE"));
    await send(sms("signal-fawry-02", "تم دفع EGP 500.00 عند VODAFONE.", "Fawry"));
    expect(await ledger()).toHaveLength(1);
    expect(await caller.pending()).toEqual([expect.objectContaining({ possibleDuplicate: true })]);
  });

  it("keeps one row when InstaPay or the bank says a joined transfer again in other words", async () => {
    await send(sms("signal-again-01", "تم تحويل 500 جم إلى Mona Adel. رقم مرجعي 990470670167", "InstaPay"));
    await send(sms("signal-again-02", "تم تحويل 500.50 جم من حساب رقم 87654321 بنجاح إلى فرد. رقم مرجعي 990470670167", "NBE"));
    expect(await ledger()).toHaveLength(1);
    await send(sms("signal-again-03", "عملية ناجحة: تم تحويل 500 جم إلى Mona Adel. رقم مرجعي 990470670167", "InstaPay"));
    await send(sms("signal-again-04", "عملية ناجحة: تم تحويل 500.50 جم من حساب رقم 87654321 إلى فرد. رقم مرجعي 990470670167", "NBE"));
    expect(await ledger()).toHaveLength(1);
    expect(await caller.pending()).toEqual([]);
  });

  it("lists a payment that waits for an answer after any number of newer ones", async () => {
    await send(sms("signal-old-01", "Purchase USD 9.99 at NETFLIX."));
    const [waiting] = await caller.pending();
    const [row] = await events();
    const rest = { ...row, id: undefined };
    await db.insert(captureEvents).values(Array.from({ length: 31 }, (_, n) => ({ ...rest, primarySignalId: 2_000_000_000 + n, status: "recorded", createdAt: new Date(row.createdAt.getTime() + (n + 1) * 1000) })));
    const list = await caller.activity({ limit: 30 });
    expect(list).toHaveLength(31);
    expect(list.filter((item) => item.state === "review").map((item) => item.eventId)).toEqual([waiting.eventId]);
    expect(list.at(-1)!.eventId).toBe(waiting.eventId);
  });

  it("does not record an app's notification again when the app posts it again", async () => {
    const first = purchase("signal-post-01");
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    await send({ ...first, postedAt: ago(60) });
    await send({ ...first, id: "signal-post-02", postedAt: ago(20) });
    expect(await ledger()).toHaveLength(1);
    expect(await caller.pending()).toEqual([]);
    const plain = { ...first, text: "تم خصم EGP 60.00 من بطاقتك رقم 1234 عند COSTA." };
    await send({ ...plain, id: "signal-post-03", postedAt: ago(60) });
    await send({ ...plain, id: "signal-post-04", postedAt: ago(20) });
    expect(await ledger()).toHaveLength(2);
    expect(await caller.pending()).toHaveLength(1);
  });

  it("asks which way a transfer went when the message does not say, and records it that way", async () => {
    await send(sms("signal-way-01", "حوالة بمبلغ 900.00 جنيه على حسابك رقم 87654321"));
    const [waiting] = await caller.pending();
    expect(waiting.reading.direction).toBeNull();
    const [job] = await db.select().from(captureAiJobs).where(mine(captureAiJobs));
    expect((job.notice as { actions: string[] }).actions).toEqual([]);
    await expect(caller.answer({ eventId: waiting.eventId, action: "record" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await caller.answer({ eventId: waiting.eventId, action: "record", direction: "in" });
    expect(await ledger()).toEqual([expect.objectContaining({ type: "income", amount: "900.00" })]);
    expect((await events())[0]).toMatchObject({ direction: "in", kind: "transfer_in", status: "recorded" });
  });

  it("asks about the same words twice from one channel instead of recording them twice", async () => {
    const text = "تم خصم 50 جنيه من بطاقتك رقم 1234 عند COSTA";
    await send(sms("signal-cof-01", text), sms("signal-cof-02", text));
    expect(await ledger()).toHaveLength(1);
    const pending = await caller.pending();
    expect(pending).toHaveLength(1);
    expect(pending[0].possibleDuplicate).toBe(true);
    const [job] = (await db.select().from(captureAiJobs).where(mine(captureAiJobs))).filter((item) => item.notice);
    expect(job).toBeTruthy();
  });

  it("keeps a foreign charge without its pound value for the user, records it once from the button however often it is tapped", async () => {
    await send(sms("signal-usd-01", "Your card 1234 was charged USD 20.00 at OPENAI"));
    expect(await ledger()).toHaveLength(0);
    const [waiting] = await caller.pending();
    expect(waiting.reading).toMatchObject({ amount: { value: 20, currency: "USD" } });
    await expect(caller.answer({ eventId: waiting.eventId, action: "record" })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const answered = await caller.answer({ eventId: waiting.eventId, action: "record", amountEgp: 990 });
    expect((await caller.answer({ eventId: waiting.eventId, action: "record", amountEgp: 990 })).expenseId).toBe(answered.expenseId);
    const tap = await (await post("/api/capture/v1/actions", { actionId: "action-0001", eventId: waiting.eventId, action: "record" })).json();
    expect(tap.expenseId).toBe(answered.expenseId);
    const rows = await ledger();
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].amount)).toBe(990);
  });

  it("does not bring back a recorded payment the user deleted when a late signal of it arrives", async () => {
    await send(purchase("signal-del-01"));
    const [row] = await ledger();
    await deleteLedgerEntry(owner, row.id);
    await send(sms("signal-del-02", "تم خصم EGP 450.00 من بطاقتك رقم 1234 عند CARREFOUR MAADI المتاح EGP 4,500.75"));
    expect(await ledger()).toHaveLength(0);
    expect(await caller.pending()).toHaveLength(0);
  });

  it("files a refund where its purchase was filed, as a negative row", async () => {
    await send(purchase("signal-ref-01", "300.00", "ZARA CITY STARS"));
    const [bought] = await ledger();
    await updateLedgerEntry(owner, bought.id, { category: "تسوق", subCategory: "ملابس" });
    await send(sms("signal-ref-02", "تم استرداد مبلغ 300.00 جنيه من ZARA CITY STARS إلى بطاقتك رقم 1234"));
    const negative = (await ledger()).find((row) => Number(row.amount) < 0);
    expect(negative).toMatchObject({ category: "تسوق", subCategory: "ملابس", type: "expense" });
    expect(Number(negative!.amount)).toBe(-300);
  });

  it("takes a cancelled purchase back from its purchase, by the shop or by the card and the very amount", async () => {
    await send(purchase("signal-rev-01", "500.00", "B TECH"));
    const [bought] = await ledger();
    await updateLedgerEntry(owner, bought.id, { category: "تسوق", subCategory: "إلكترونيات" });
    // The cancellation names no shop: the card and the amount tie it to the purchase.
    await send(sms("signal-rev-02", "تم إلغاء عملية بمبلغ 500.00 جنيه على بطاقتك رقم 1234"));
    const rows = await ledger();
    expect(rows).toHaveLength(2);
    const back = rows.find((row) => Number(row.amount) < 0);
    expect(back).toMatchObject({ category: "تسوق", subCategory: "إلكترونيات", type: "expense" });
    expect(rows.some((row) => row.type === "income")).toBe(false);
  });

  it("returns a captured refund to the original transaction's exact user-selected purpose", async () => {
    const purpose = { category: "groceries", sub: "vegetables_fruits" };
    await send(purchase("signal-ref-purpose-01", "300.00", "GREEN CORNER"));
    const [original] = await ledger();
    await updateLedgerEntry(owner, original.id, { purpose });
    await send(sms("signal-ref-purpose-02", "تم استرداد مبلغ 50.00 جنيه من GREEN CORNER إلى بطاقتك رقم 1234"));
    const rows = await ledger();
    expect(rows).toHaveLength(2);
    expect(rows.find(row => Number(row.amount) < 0)).toMatchObject({
      amount: "-50.00", type: "expense", purposeCategoryId: purpose.category, purposeSubId: purpose.sub, purposeVersion: TAXONOMY_VERSION,
    });
    expect(rows.filter(row => row.purposeCategoryId === purpose.category && row.purposeSubId === purpose.sub)
      .reduce((sum, row) => sum + Number(row.amount), 0)).toBe(250);
  });

  it.each([true, false])("uses durable commitment matching and honors capture linking access (%s)", async (enabled) => {
    await setting("feature_commitment_capture_link_free", String(enabled));
    const commitments = commitmentsRouter.createCaller({ user: { id: owner.userId, type: "local", role: "user", plan: "free" } } as never);
    const commitment = await commitments.create({ shape: "recurring", kind: "subscription", title: "NILE MONTHLY", startDay: businessDateKey(), amount: 450 });
    try {
      await send(purchase("signal-queue-01", "450.00", "NILE MONTHLY"));
      await send(sms("signal-queue-02", "تم خصم EGP 450.00 من بطاقتك رقم 1234 عند NILE MONTHLY المتاح EGP 4,500.75"));
      const [row] = await ledger();
      const queue = () => db.select().from(ledgerCommitmentJobs).where(mine(ledgerCommitmentJobs));
      const allocations = () => db.select().from(cashflowSettlements).where(mine(cashflowSettlements));
      expect(await ledger()).toHaveLength(1);
      if (enabled) {
        // Linked as soon as it was recorded, not at the next sweep; nothing is left for the sweep.
        expect(await allocations()).toMatchObject([{ cashflowId: commitment.id, expenseId: row.id, amount: "450.00" }]);
        expect(await queue()).toHaveLength(0);
      } else {
        // Without the plan's access the payment's job waits, and the sweep drops it without linking.
        expect(await queue()).toMatchObject([{ expenseId: row.id }]);
        await sweepLedgerCommitmentJobs();
        expect(await queue()).toHaveLength(0);
        expect(await allocations()).toHaveLength(0);
      }
    } finally {
      await clearSetting("feature_commitment_capture_link_free");
    }
  });

  it("records on the card's wallet and moves its balance to the message's", async () => {
    const [made] = await db.insert(userWallets).values({ userId: owner.userId, userType: "local", name: "CIB Visa", provider: "Visa", lastFourDigits: "1234", balance: "100.00" });
    // Only a wallet the user said holds their own money follows a message's balance (decision 0047).
    await caller.setWalletKind({ walletId: made.insertId, kind: "debit" });
    await send(purchase("signal-wal-01"));
    const [wallet] = await db.select().from(userWallets).where(mine(userWallets));
    const [row] = await ledger();
    expect(row.walletId).toBe(wallet.id);
    expect(Number(wallet.balance)).toBe(4500.75);
    expect(wallet.balanceSource).toBe("bank_message");
  });

  it("asks which account when two cards end alike, and after one answer the bank's next payment lands on its own", async () => {
    // Two cards at two banks that end with the same digits, neither tied to its bank yet.
    await db.insert(userWallets).values({ userId: owner.userId, userType: "local", name: "CIB Visa", provider: "Visa", lastFourDigits: "1234" });
    const [other] = await db.insert(userWallets).values({ userId: owner.userId, userType: "local", name: "NBE", provider: "Visa", lastFourDigits: "1234" });
    await send(purchase("signal-two-cards-01"));
    const [row] = await ledger();
    expect(row.walletId).toBeNull();
    expect((row.parsedMetadata as { capture: { details: { walletPending: boolean } } }).capture.details.walletPending).toBe(true);

    // The person says it was the CIB card: the question is closed and that wallet learns the bank.
    const [cib] = await db.select().from(userWallets).where(and(mine(userWallets), eq(userWallets.name, "CIB Visa")));
    await updateLedgerEntry(owner, row.id, { walletId: cib.id });
    const [answered] = await ledger();
    expect((answered.parsedMetadata as { capture: { details: { walletPending: boolean } } }).capture.details.walletPending).toBe(false);
    const [learned] = await db.select().from(userWallets).where(eq(userWallets.id, cib.id));
    expect(learned.captureSourceSlug).toBe("cib");

    await send(purchase("signal-two-cards-02", "99.00"));
    const rows = await ledger();
    expect(rows.find((item) => Number(item.amount) === 99)?.walletId).toBe(cib.id);
    expect(rows.some((item) => item.walletId === other.insertId)).toBe(false);
  });

  it("lands a wallet's every message on its one account, though each carries its own operation number", async () => {
    const wallets = walletRouter.createCaller({ user: { id: owner.userId, type: "local", role: "user", plan: "free", name: "Capture Test" } } as never);
    const made = await wallets.createWallet({ name: "فودافون كاش", provider: "Vodafone Cash", captureSourceSlug: "vodafone_cash" });
    // An Arabic phone's messaging app wraps the sender in invisible direction marks.
    const isolated = (value: string) => String.fromCharCode(0x200f, 0x2068) + value + String.fromCharCode(0x2069);
    const receipt = (id: string, amount: string, operation: string, sender = "VF-Cash") => sms(id,
      `تم تحويل ${amount} جنيه إلى Mona Adel. رصيد حسابك فى فودافون كاش الحالي 90.54.\nتاريخ العملية 04:08 26-12-22 :\nرقم العملية ${operation} :`, isolated(sender));
    await send(receipt("signal-vf-op-01", "5.00", "012345678901"));
    await send(receipt("signal-vf-op-02", "7.00", "019876543210"));
    // A name for the operation's number that no list holds, beside "حسابك": the model says it is not the account's.
    await send(sms("signal-vf-op-04", "تم تحويل 8.00 جنيه إلى Mona Adel. من حسابك المعرّف 778899001122", isolated("VF-Cash")));
    const rows = await ledger();
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.walletId).toBe(Number(made.insertId));
      expect((row.parsedMetadata as { capture: { details: { walletPending?: boolean } } }).capture.details.walletPending).not.toBe(true);
    }
    const [wallet, ...others] = await db.select().from(userWallets).where(mine(userWallets));
    expect(others).toEqual([]);
    expect(wallet.lastFourDigits).toBeNull();

    // The same words from a person's number record nothing, marks or not.
    await send(receipt("signal-vf-op-03", "9.00", "011111111111", "+20 100 123 4567"));
    expect(await ledger()).toHaveLength(3);
  });

  it("lands a message on the wallet whose own word it carries, even when another card ends alike", async () => {
    const wallets = walletRouter.createCaller({ user: { id: owner.userId, type: "local", role: "user", plan: "free", name: "Capture Test" } } as never);
    await wallets.createWallet({ name: "CIB Visa", provider: "Visa", lastFourDigits: "1234", captureSourceSlug: "cib" });
    const made = await wallets.createWallet({ name: "CIB Platinum", provider: "Visa", lastFourDigits: "1234", captureSourceSlug: "cib", captureMark: "Platinum" });
    await expect(wallets.createWallet({ name: "x", provider: "Visa", captureMark: "EGP" })).rejects.toThrow(/كل رسايل البنوك/);
    await expect(wallets.createWallet({ name: "x", provider: "Visa", captureSourceSlug: "no-such-bank" })).rejects.toThrow(/من القايمة/);
    expect((await wallets.getWallets()).find((wallet) => wallet.id === Number(made.insertId))?.captureMark).toBe("platinum");

    await send(purchase("signal-mark-01", "450.00", "PLATINUM LOUNGE"));
    const [row] = await ledger();
    expect(row.walletId).toBe(Number(made.insertId));

    // Clearing the word puts the two alike cards back to a question.
    await wallets.updateWallet({ id: Number(made.insertId), captureMark: null });
    expect((await wallets.getWallets()).every((wallet) => wallet.captureMark === null)).toBe(true);
  });

  it("asks once whether two legs at two sources are one move, and files the name as the person's own after yes", async () => {
    const out = (id: string) => sms(id, "تم تحويل 2000.00 جنيه إلى Mahmoud Ali", "CIB");
    const back = (id: string) => sms(id, "تم استلام تحويل بمبلغ 2000.00 جنيه من Mahmoud Ali", "VF-Cash");
    await send(out("signal-own-01"));
    await send(back("signal-own-02"));
    let rows = await ledger();
    expect(rows).toHaveLength(2);
    const pending = (row: typeof rows[number]) => (row.parsedMetadata as { capture: { details: { ownPairPending?: boolean } } }).capture.details.ownPairPending;
    expect(rows.every((row) => pending(row) === true)).toBe(true);

    expect(await caller.answerOwnPair({ expenseId: rows[0].id, own: true })).toEqual({ result: "own" });
    rows = await ledger();
    for (const row of rows) {
      expect(row.movementKind).toBe("own_transfer");
      expect(pending(row)).toBe(false);
    }

    // The same name later is the person's own move on its own, and asks nothing.
    await send(sms("signal-own-03", "تم تحويل 1500.00 جنيه إلى Mahmoud Ali", "CIB"));
    const third = (await ledger()).find((row) => !rows.some((item) => item.id === row.id))!;
    expect(third.movementKind).toBe("own_transfer");
  });

  it("asks whether a bank message repeats a payment the person typed, and keeps one row with what the typed one knew", async () => {
    // Typed first, filed by the person under groceries.
    const { id: typedId } = await createLedgerEntry(owner, {
      type: "expense", amount: 450, category: "بقالة وتموين", subCategory: "سوبر ماركت", description: "كارفور", rawText: "كارفور 450",
      source: "voice", date: new Date(), purpose: { category: "groceries", sub: "supermarket" },
    });
    await send(purchase("signal-same-01"));
    let rows = await ledger();
    expect(rows).toHaveLength(2);
    const bank = rows.find((row) => row.source === "sms")!;
    expect((bank.parsedMetadata as { capture: { details: { samePending?: boolean } } }).capture.details.samePending).toBe(true);

    expect(await caller.answerSamePayment({ expenseId: bank.id, same: true })).toMatchObject({ result: "merged", keptId: bank.id });
    rows = await ledger();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: bank.id, purposeCategoryId: "groceries", purposeSubId: "supermarket" });
    expect(rows.some((row) => row.id === typedId)).toBe(false);
  });

  it("asks the same of a payment typed after its bank message, and stops asking when one of the two is deleted", async () => {
    await send(purchase("signal-late-01"));
    const [bank] = await ledger();
    const type = (amount = 450, extra: Record<string, unknown> = {}) => createLedgerEntry(owner, { type: "expense", amount, category: "بقالة وتموين", subCategory: "سوبر ماركت",
      description: "كارفور", rawText: "كارفور 450", source: "voice", date: new Date(), purpose: { category: "groceries", sub: "supermarket" }, ...extra });
    const pending = async () => (await ledger()).filter((row) => ledgerEntryWithPurpose(row).needsSameCheck).map((row) => row.id).sort();

    // Another amount, money coming in, and a business's row are other payments.
    await type(451);
    await type(450, { type: "income", category: "دخل آخر", subCategory: "عام", purpose: undefined });
    expect(await pending()).toEqual([]);

    const { id: typed } = await type();
    expect(await pending()).toEqual([bank.id, typed].sort());
    expect(await caller.samePayments({ ids: [typed!] })).toEqual([{ expenseId: typed, amount: 450 }]);
    const google = captureRouter.createCaller({ user: { id: owner.userId, type: "oauth", role: "user", plan: "free" } } as never);
    expect(await google.samePayments({ ids: [typed!] })).toEqual([]);

    // Taken back from the saving screen: the bank's row asks nothing any more, and a new typed one is asked about.
    await deleteLedgerEntry(owner, typed!);
    expect(await pending()).toEqual([]);
    const { id: second } = await type();
    expect(await caller.answerSamePayment({ expenseId: second!, same: true })).toMatchObject({ result: "merged", keptId: bank.id });
    const kept = (await ledger()).filter((row) => row.type === "expense" && Number(row.amount) === 450);
    expect(kept).toEqual([expect.objectContaining({ id: bank.id, purposeCategoryId: "groceries" })]);
    expect(await pending()).toEqual([]);
  });

  it("asks about the payment of the same day when the same amount is paid every day", async () => {
    const day = (days: number) => new Date(Date.now() - days * 86_400_000);
    for (const days of [2, 1, 0]) await send({ ...purchase(`signal-fare-${days}`, "15.00", `METRO ${days}`), text: `تم خصم EGP 15.00 من بطاقتك رقم 1234 عند METRO LINE ${"ABC"[days]}.`, postedAt: day(days).toISOString() });
    const { id } = await createLedgerEntry(owner, { type: "expense", amount: 15, category: "مواصلات", description: "مترو", source: "manual", date: day(1) });
    const [asked] = (await ledger()).filter((row) => row.id !== id && ledgerEntryWithPurpose(row).needsSameCheck);
    expect(asked.description).toContain("METRO LINE B");
  });

  it("asks about one of two equal payments of the day when the person types one of them", async () => {
    await send(sms("signal-pair-01", "تم خصم EGP 45.00 من بطاقتك رقم 1234 عند COSTA MAADI."));
    await send(sms("signal-pair-02", "تم خصم EGP 45.00 من بطاقتك رقم 1234 عند CILANTRO."));
    const { id } = await createLedgerEntry(owner, { type: "expense", amount: 45, category: "أكل وشرب", description: "قهوة", source: "manual", date: new Date() });
    expect(await caller.samePayments({ ids: [id!] })).toEqual([{ expenseId: id, amount: 45 }]);
    expect(await caller.answerSamePayment({ expenseId: id!, same: true })).toMatchObject({ result: "merged" });
    expect((await ledger()).filter((row) => Number(row.amount) === 45)).toHaveLength(2);
  });

  it("moves a card's wallet to the balance a balance-only message gives, and records nothing", async () => {
    const [made] = await db.insert(userWallets).values({ userId: owner.userId, userType: "local", name: "CIB Visa", provider: "Visa", lastFourDigits: "1234", balance: "100.00" });
    await caller.setWalletKind({ walletId: made.insertId, kind: "debit" });
    const { jobs } = await send({ ...purchase("signal-bal-01"), text: "Your available balance on card **1234 is EGP 3,200.50" });
    expect(jobs[0].outcome).toBe("not_transaction");
    const [wallet] = await db.select().from(userWallets).where(mine(userWallets));
    expect(Number(wallet.balance)).toBe(3200.5);
    expect(await events()).toHaveLength(0);
  });

  it("holds what is over the free limit, says so once, and records it all on an upgrade", async () => {
    await setting("capture_monthly_limit_free", "2");
    try {
      for (const [index, amount] of ["101.00", "102.00", "103.00", "104.00"].entries()) await send(purchase(`signal-lim-0${index}`, amount, `SHOP ${index} MAADI`));
      expect(await ledger()).toHaveLength(2);
      expect((await caller.status()).usage).toMatchObject({ limit: 2, used: 2, held: 2 });
      const notices = (await db.select().from(captureAiJobs).where(mine(captureAiJobs))).filter((job) => (job.notice as { title?: string } | null)?.title === "وصلت لحد الشهر");
      expect(notices).toHaveLength(1);
      await db.update(localUsers).set({ plan: "pro" }).where(eq(localUsers.id, owner.userId));
      expect(await releaseHeldEvents(owner)).toEqual({ released: 2, recorded: 2 });
      expect(await ledger()).toHaveLength(4);
      expect(await releaseHeldEvents(owner)).toEqual({ released: 0, recorded: 0 });
    } finally {
      await clearSetting("capture_monthly_limit_free");
    }
  });

  it("remembers where the user filed a merchant and files the next payment there", async () => {
    await send(purchase("signal-mem-01", "60.00", "BIM MARKET"));
    const [first] = await ledger();
    await updateLedgerEntry(owner, first.id, { category: "أكل وشرب", subCategory: "بقالة" });
    await send(purchase("signal-mem-02", "75.00", "BIM MARKET"));
    const second = (await ledger()).find((row) => Number(row.amount) === 75);
    expect(second).toMatchObject({ category: "أكل وشرب", subCategory: "بقالة" });
  });

  it("records without the streak, and takes a recording back on undo", async () => {
    const { jobs } = await send(purchase("signal-auto-01"));
    expect((jobs[0].notice as { actions: string[]; title: string }).actions).toEqual(["undo"]);
    expect((jobs[0].notice as { title: string }).title).toContain("اتسجلت");
    const [row] = await ledger();
    expect((row.parsedMetadata as { capture: { auto: boolean } }).capture.auto).toBe(true);
    const [user] = await db.select({ streak: localUsers.currentStreak }).from(localUsers).where(eq(localUsers.id, owner.userId));
    expect(user.streak ?? 0).toBe(0);
    const undo = await (await post("/api/capture/v1/actions", { actionId: "action-undo-1", eventId: jobs[0].eventId, action: "undo" })).json();
    expect(undo.result).toBe("dismissed");
    expect(await ledger()).toHaveLength(0);
    expect((await caller.status()).usage.used).toBe(0);
  });

  describe("running capture", () => {
    const recordMany = async (count: number) => {
      await send(...Array.from({ length: count }, (_, i) => purchase(`signal-ops-${String(i).padStart(2, "0")}`, `${100 + i}.00`, `SHOP ${i} MAADI`)));
      const all = await events();
      expect(all.filter((event) => event.status === "recorded")).toHaveLength(count);
      return all;
    };

    const PEOPLE = [88831, 88832, 88833, 88834];
    /** Payments other people's phones recorded on their own from the bank, some of them taken back. */
    const othersRecorded = async (people: number[], auto: number, undone: number) => {
      const now = new Date();
      await db.insert(captureEvents).values(people.flatMap((userId) => Array.from({ length: auto }, (_, i) => ({
        userId, userType: "local", status: i < undone ? "dismissed" : "recorded", kind: "card_purchase", direction: "out", amount: `${200 + i}.00`, currency: "EGP",
        occurredAt: now, firstReceivedAt: now, autoRecorded: true, sourceSlug: "cib", channels: [], primarySignalId: 1, deviceId: 1,
      }))));
    };
    afterEach(async () => {
      await db.delete(captureEvents).where(inArray(captureEvents.userId, PEOPLE));
      await clearSetting("capture_paused_sources");
      await clearSetting("capture_breaker_since");
    });

    it("never stops a bank for what one person takes back, however much", async () => {
      await othersRecorded(PEOPLE.slice(1), 10, 0);
      await othersRecorded([PEOPLE[0]], 100, 100);
      expect(await runCaptureBreaker()).toEqual([]);
      // Two people are still not several.
      await othersRecorded([PEOPLE[1]], 5, 5);
      expect(await runCaptureBreaker()).toEqual([]);
    });

    it("does not count a recording taken back because the same payment stands in the ledger", async () => {
      await othersRecorded(PEOPLE, 10, 3);
      await db.insert(expenses).values(PEOPLE.flatMap((userId) => [200, 201, 202].map((amount) => ({ userId, userType: "local", type: "expense", amount: `${amount}.00`, category: "طعام", date: new Date() }))));
      try {
        expect(await runCaptureBreaker()).toEqual([]);
      } finally {
        await db.delete(expenses).where(inArray(expenses.userId, PEOPLE));
      }
      expect(await runCaptureBreaker()).toEqual(["cib"]);
    });

    it("lets a stopped bank go, and judges it on what it records from there", async () => {
      await othersRecorded(PEOPLE, 10, 3);
      expect(await runCaptureBreaker()).toEqual(["cib"]);
      const later = new Date(Date.now() + 5000);
      expect(await resumeSource("cib", later)).toBe(true);
      expect(await resumeSource("cib", later)).toBe(false);
      expect(autoPolicyOf(await getSystemSettings()).paused.has("cib")).toBe(false);
      expect(await runCaptureBreaker(later)).toEqual([]);
    });

    it("stops recording a bank on its own when several people take too many of its recordings back", async () => {
      const recorded = await recordMany(20);
      for (const [i, event] of recorded.slice(0, 2).entries()) {
        await post("/api/capture/v1/actions", { actionId: `action-ops-undo-${i}`, eventId: event.id, action: "undo" });
      }
      expect(await runCaptureBreaker()).toEqual([]);
      await othersRecorded(PEOPLE, 5, 1);
      try {
        expect(await runCaptureBreaker()).toEqual(["cib"]);
        expect(autoPolicyOf(await getSystemSettings()).paused.has("cib")).toBe(true);
        const funnel = await captureFunnel(1);
        expect(funnel.rows.find((row) => row.sourceSlug === "cib" && row.kind === "card_purchase")).toMatchObject({ auto: 40, autoUndone: 6, recorded: 34 });
        // Paused: the next one waits for the user instead of being recorded.
        await send(purchase("signal-ops-paused", "500.00", "PAUSED SHOP"));
        expect((await caller.pending()).length).toBe(1);
      } finally {
        await clearSetting("capture_paused_sources");
      }
    });

    it("takes back one bank's recordings in a period, counting first, and gives the month back", async () => {
      await recordMany(3);
      const range = { sourceSlug: "cib", from: new Date(Date.now() - 3600_000), to: new Date(Date.now() + 3600_000), onlyAuto: true };
      expect(await previewBulkUndo(range)).toMatchObject({ rows: 3 });
      expect(await applyBulkUndo(range)).toBe(3);
      expect(await ledger()).toHaveLength(0);
      expect((await caller.status()).usage.used).toBe(0);
    });
  });

  describe("who may send, and how much", () => {
    it("refuses a build older than the oldest allowed, and takes the version the app ships with", async () => {
      const withVersion = (version: string, id: string) => app.request("/api/capture/v1/signals", {
        method: "POST", headers: { "content-type": "application/json", "x-capture-device": token, "x-client-version": version },
        body: JSON.stringify({ signals: [purchase(id)] }),
      });
      expect((await withVersion("0.9.9", "signal-old-01")).status).toBe(426);
      // The store builds carry mobile/app/pubspec.yaml's version unless a release tag overrides it.
      const shipped = /^version:\s*([0-9.]+)/m.exec(readFileSync("mobile/app/pubspec.yaml", "utf8"))?.[1];
      expect(shipped).toBeTruthy();
      expect((await withVersion(shipped!, "signal-shipped-01")).status).toBe(200);
      await settle();
    });

    it("is closed to a user outside the beta list, and opens again when the list is empty", async () => {
      await setting("capture_beta_users", "local:1");
      try {
        expect((await post("/api/capture/v1/signals", { signals: [purchase("signal-beta-01")] })).status).toBe(503);
        expect((await caller.status()).enabled).toBe(false);
      } finally {
        await clearSetting("capture_beta_users");
      }
      expect((await post("/api/capture/v1/signals", { signals: [purchase("signal-beta-02")] })).status).toBe(200);
    });

    it("lets a free user register two phones", async () => {
      await caller.registerDevice({ platform: "android", installationId: "install-0002" });
      await expect(caller.registerDevice({ platform: "android", installationId: "install-0003" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    });

    it("stops a user's phones for the day past the daily cap", async () => {
      await setting("capture_daily_signal_limit", "3");
      try {
        expect((await post("/api/capture/v1/signals", { signals: [purchase("signal-day-01"), purchase("signal-day-02", "20.00")] })).status).toBe(200);
        const over = await post("/api/capture/v1/signals", { signals: [purchase("signal-day-03", "30.00"), purchase("signal-day-04", "40.00")] });
        expect(over.status).toBe(429);
        expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
      } finally {
        await clearSetting("capture_daily_signal_limit");
      }
    });

    it("drops the messages of a card the user ignores, and keeps nothing of them", async () => {
      const marker = await caller.ignore({ kind: "ignore_card", value: "1234" });
      const { results } = await send(purchase("signal-ign-01"));
      expect(results[0]).toMatchObject({ result: "ignored", reason: "user_ignored" });
      expect(await db.select().from(captureSignals).where(mine(captureSignals))).toHaveLength(0);
      await caller.unignore({ id: marker.id });
      await send(purchase("signal-ign-02"));
      expect(await ledger()).toHaveLength(1);
    });

    it("ignores an SMS from a person's number and a message without a keyword", async () => {
      const { results } = await send(sms("signal-person", "تم خصم 50 جنيه", "+201001234567"), sms("signal-chat", "هتيجي امتى؟", "CIB"));
      expect(results.map((item: { reason: string }) => item.reason)).toEqual(["personal_sender", "no_keyword"]);
      expect(await db.select().from(captureSignals).where(mine(captureSignals))).toHaveLength(0);
    });
  });

  describe("looking after the user's capture", () => {
    const notices = () => db.select().from(inAppNotifications).where(mine(inAppNotifications));
    const beat = (access: boolean) => post("/api/capture/v1/heartbeat", { access, notifications: true, waiting: 0, lastCaptureAt: null, appVersion: "1.0.0" });

    it("tells the user once when a phone loses notification access, and again only after it came back", async () => {
      await beat(false);
      await beat(false);
      expect(await notices()).toHaveLength(1);
      await beat(true);
      await beat(false);
      expect(await notices()).toHaveLength(2);
    });

    it("tells the user when the phone keeps the app asleep though the access is still granted", async () => {
      const asleepSince = (hours: number) => post("/api/capture/v1/heartbeat", {
        access: true, notifications: true, waiting: 0, lastCaptureAt: null, batteryUnrestricted: false,
        listenerSeenAt: new Date(Date.now() - hours * 3600_000).toISOString(),
      });
      pushed.length = 0;
      await asleepSince(2);
      expect(await notices()).toHaveLength(0);
      await asleepSince(30);
      await asleepSince(36);
      expect(await notices()).toMatchObject([{ actionUrl: "/more/capture" }]);
      expect(pushed).toEqual([expect.objectContaining({ type: "bank_capture_stopped" })]);
      await asleepSince(0);
      await asleepSince(30);
      expect(await notices()).toHaveLength(2);
    });

    it("gives the phone every name a listed bank sends under, and no messaging app's own", async () => {
      const config = await (await app.request("/api/capture/v1/config", { headers: { "x-capture-device": token } })).json();
      const cib = config.sources.find((source: { slug: string }) => source.slug === "cib");
      expect(cib.senderNames).toEqual(expect.arrayContaining(["cib"]));
      expect(config.sources.filter((source: { kind: string }) => source.kind === "sms_app").every((source: { senderNames: string[] }) => source.senderNames.length === 0)).toBe(true);
    });

    it("tells the user once about a phone silent for two days", async () => {
      await db.update(captureDevices).set({ lastHeartbeatAt: new Date(Date.now() - 3 * 24 * 3600_000), lastSeenAt: null, createdAt: new Date(Date.now() - 5 * 24 * 3600_000) }).where(eq(captureDevices.id, deviceId));
      await runSilentDevices();
      await runSilentDevices();
      expect(await notices()).toHaveLength(1);
    });

    const accounts = walletRouter.createCaller({ user: { id: owner.userId, type: "local", role: "user", plan: "free", name: "Capture Test" } } as never);
    const walletsNow = () => db.select().from(userWallets).where(mine(userWallets)).orderBy(userWallets.id);
    const later = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

    it("makes an account for a card the first time it pays, never offers it, and never makes it again once deleted", async () => {
      await send(purchase("signal-wo-01", "10.00", "SHOP A MAADI"), purchase("signal-wo-02", "20.00", "SHOP B MAADI"));
      const made = await walletsNow();
      expect(made).toHaveLength(1);
      expect(made[0]).toMatchObject({ captureSourceSlug: "cib", lastFourDigits: "1234" });
      expect((await ledger()).every((row) => row.walletId === made[0].id)).toBe(true);
      expect(await caller.walletOffers()).toHaveLength(0);
      expect((await accounts.getWallets())[0]).toMatchObject({ fromMessages: "new" });
      await accounts.reviewWallet({ id: made[0].id });
      expect((await accounts.getWallets())[0]).toMatchObject({ fromMessages: "seen" });
      await accounts.deleteWallet({ id: made[0].id });
      await send(purchase("signal-wo-03", "30.00", "SHOP C MAADI"));
      expect(await walletsNow()).toHaveLength(0);
    });

    it("makes a second account for a second card of the same bank", async () => {
      await send(purchase("signal-two-01"));
      await send({ ...purchase("signal-two-02"), text: "تم خصم EGP 50.00 من بطاقتك رقم 5678 عند SHOP X المتاح EGP 100.00" });
      expect((await walletsNow()).map((wallet) => wallet.lastFourDigits)).toEqual(["1234", "5678"]);
    });

    it("names an account after a sender the catalog does not know, and finds it however the phone spells it", async () => {
      await send(sms("signal-unk-01", "تم خصم 60.00 جنيه من محفظتك عند SHOP W", "ZetaWallet"));
      await send(sms("signal-unk-02", "تم خصم 40.00 جنيه من محفظتك عند SHOP V", "ZETA-WALLET"));
      const made = await walletsNow();
      expect(made).toHaveLength(1);
      expect(made[0]).toMatchObject({ name: "ZetaWallet", captureSourceSlug: null });
      expect((await ledger()).every((row) => row.walletId === made[0].id)).toBe(true);
      expect((await accounts.getWallets())[0]).toMatchObject({ captureSender: "zetawallet" });
    });

    it("ignores a message whose sender is a contact's name", async () => {
      const { results } = await send(sms("signal-person-01", "تم خصم 60 جنيه", "أحمد علي"));
      expect(results[0]).toMatchObject({ result: "ignored", reason: "personal_sender" });
      expect(await walletsNow()).toHaveLength(0);
    });

    it("asks before giving a card's digits to an account of that bank that has none, then learns them", async () => {
      const { insertId } = await accounts.createWallet({ name: "CIB", provider: "CIB", captureSourceSlug: "cib" });
      await send(purchase("signal-ask-01"));
      expect(await walletsNow()).toHaveLength(1);
      const [row] = await ledger();
      expect(row.walletId).toBeNull();
      expect((row.parsedMetadata as { capture: { details: { walletPending: boolean } } }).capture.details.walletPending).toBe(true);
      await updateLedgerEntry(owner, row.id, { walletId: Number(insertId) });
      expect((await walletsNow())[0].lastFourDigits).toBe("1234");
      await send(purchase("signal-ask-02", "12.00", "SHOP Q"));
      expect((await ledger()).every((entry) => entry.walletId === Number(insertId))).toBe(true);
    });

    it("keeps cash kept by hand out of every message", async () => {
      await accounts.createWallet({ name: "كاش", provider: "Cash", balanceKind: "cash" });
      await send(purchase("signal-cash-01"));
      const made = await walletsNow();
      expect(made).toHaveLength(2);
      const [row] = await ledger();
      expect(row.walletId).toBe(made[1].id);
      expect((row.parsedMetadata as { capture: { details: { walletPending: boolean } } }).capture.details.walletPending).toBe(false);
    });

    it("puts InstaPay's own message on the one bank account, and never makes an InstaPay account", async () => {
      await send(purchase("signal-ipa-00"));
      await send(sms("signal-ipa-01", "تم تحويل 200 جم إلى MONA ADEL.", "InstaPay"));
      const made = await walletsNow();
      expect(made).toHaveLength(1);
      expect((await ledger()).every((row) => row.walletId === made[0].id)).toBe(true);
    });

    it("keeps a credit card as what is owed, moved by purchases and by the credit the bank says is left", async () => {
      await send(sms("signal-cc-01", "تم خصم EGP 100.00 من بطاقة الائتمان رقم 4821 عند SHOP Y.", "CIB"));
      const [card] = await walletsNow();
      expect((await accounts.getWallets())[0]).toMatchObject({ balanceKind: "credit", creditPosition: true });
      await accounts.updateWallet({ id: card.id, creditLimit: "20000", owed: "3000" });
      expect((await accounts.getWallets())[0]).toMatchObject({ owed: 3000, available: 17000, fromMessages: null });
      await send({ ...sms("signal-cc-02", "تم خصم EGP 500.00 من بطاقة الائتمان رقم 4821 عند SHOP Z.", "CIB"), postedAt: later(2) });
      expect((await accounts.getWallets())[0]).toMatchObject({ owed: 3500, available: 16500 });
      await send({ ...sms("signal-cc-03", "تم خصم EGP 100.00 من بطاقة الائتمان رقم 4821 عند SHOP U الحد المتاح EGP 16,000.00", "CIB"), postedAt: later(4) });
      expect((await accounts.getWallets())[0]).toMatchObject({ owed: 4000, available: 16000 });
    });

    it("asks once whether withdrawals raise cash, then moves each one into the cash account", async () => {
      await send(sms("signal-atm-01", "تم سحب 2,000 جم من ماكينة الصراف ببطاقتك رقم 1234", "CIB"));
      const [first] = await ledger();
      expect((first.parsedMetadata as { capture: { details: { atmChoicePending?: boolean } } }).capture.details.atmChoicePending).toBe(true);
      expect(await caller.atmCash()).toEqual({ on: null });
      const answered = await caller.answerAtmCash({ on: true });
      expect(answered.applied).toBe(1);
      const cash = (await walletsNow()).find((wallet) => wallet.name === "كاش");
      expect(cash).toBeDefined();
      // Made from just before the first withdrawal, so that one raises it.
      expect((await accounts.getWallets()).find((wallet) => wallet.id === cash!.id)).toMatchObject({ currentBalance: 2000 });
      await send(sms("signal-atm-02", "تم سحب 500 جم من ماكينة الصراف ببطاقتك رقم 1234", "CIB"));
      const rows = await ledger();
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        const metadata = row.parsedMetadata as { capture: { details: { atmChoicePending?: boolean } } };
        expect(row).toMatchObject({ counterWalletId: cash!.id, movementKind: "cash_transfer" });
        expect(metadata.capture.details.atmChoicePending ?? false).toBe(false);
      }
      expect((await accounts.getWallets()).find((wallet) => wallet.id === cash!.id)).toMatchObject({ currentBalance: 2500 });
    });

    it("makes an account of a long account number under its last four digits", async () => {
      // The reader keeps up to eight digits of an account number ("67890123" here).
      await send(sms("signal-acct-01", "تم خصم 300.00 جم من حسابكم رقم 1234567890123 عند SHOP L", "CIB"));
      const [made] = await walletsNow();
      expect(made).toMatchObject({ lastFourDigits: "0123" });
      expect(made.name).not.toContain("67890123");
    });

    it("keeps a credit card's debt unknown until it is given, and never turns a balance into one", async () => {
      await send(sms("signal-ccu-01", "تم خصم EGP 100.00 من بطاقة الائتمان رقم 4821 عند SHOP Y.", "CIB"));
      expect((await accounts.getWallets())[0]).toMatchObject({ balanceKind: "credit", owed: null, available: null });
      const { insertId } = await accounts.createWallet({ name: "Old card", provider: "Visa", balance: "15000" });
      await accounts.updateWallet({ id: Number(insertId), balanceKind: "credit" });
      expect((await accounts.getWallets()).find((wallet) => wallet.id === Number(insertId))).toMatchObject({ creditPosition: false, available: 15000 });
    });

    it("joins one account into another: its rows, its digits, and the next messages of both cards", async () => {
      await send(purchase("signal-merge-01"));
      await send({ ...purchase("signal-merge-02"), text: "تم خصم EGP 50.00 من بطاقتك رقم 5678 عند SHOP X المتاح EGP 100.00" });
      const [into, from] = await walletsNow();
      // A move from the one into the other becomes a move inside one account: no counter account of its own.
      const [row] = (await ledger()).filter((entry) => entry.walletId === from.id);
      await updateLedgerEntry(owner, row.id, { movementKind: "own_transfer", counterWalletId: into.id });
      await accounts.mergeWallet({ fromId: from.id, intoId: into.id });
      expect(await walletsNow()).toHaveLength(1);
      const [moved] = await db.select().from(expenses).where(and(mine(expenses), eq(expenses.id, row.id)));
      expect(moved).toMatchObject({ movementKind: "own_transfer", counterWalletId: null });
      // Editing it afterwards works: its account is no longer its own counter account.
      await updateLedgerEntry(owner, row.id, { description: "after merge" });
      expect((await ledger()).every((row) => row.walletId === into.id)).toBe(true);
      expect((await accounts.getWallets())[0]).toMatchObject({ extraDigits: ["5678"] });
      await send({ ...purchase("signal-merge-03"), text: "تم خصم EGP 70.00 من بطاقتك رقم 5678 عند SHOP M المتاح EGP 30.00" });
      expect(await walletsNow()).toHaveLength(1);
      expect((await ledger()).every((row) => row.walletId === into.id)).toBe(true);
    });

    it("deletes what capture keeps, stops every phone, and keeps the ledger", async () => {
      await send(purchase("signal-del-01"), sms("signal-del-usd", "Your card 1234 was charged USD 5.00 at ZOOM"));
      expect(await caller.deleteMyData()).toEqual({ signals: 2, waiting: 1 });
      expect(await db.select().from(captureSignals).where(mine(captureSignals))).toHaveLength(0);
      expect(await ledger()).toHaveLength(1);
      expect((await post("/api/capture/v1/signals", { signals: [purchase("signal-del-03")] })).status).toBe(403);
    });
  });

  describe("operations for the admin", () => {
    const admin = { userId: 88822, userType: "local" };
    const adminNotices = () => db.select().from(inAppNotifications).where(and(eq(inAppNotifications.userId, admin.userId), eq(inAppNotifications.userType, "local")));
    beforeEach(async () => {
      await db.delete(inAppNotifications).where(and(eq(inAppNotifications.userId, admin.userId), eq(inAppNotifications.userType, "local")));
      await db.delete(localUsers).where(eq(localUsers.id, admin.userId));
      await db.insert(localUsers).values({ id: admin.userId, name: "Capture Admin", phone: "+201000088822", password: "x", role: "admin" });
    });
    afterAll(async () => {
      await db.delete(inAppNotifications).where(and(eq(inAppNotifications.userId, admin.userId), eq(inAppNotifications.userType, "local")));
      await db.delete(localUsers).where(eq(localUsers.id, admin.userId));
    });

    it("keeps the merchant in the stored text, and still removes the card", async () => {
      await send({ ...purchase("signal-keep-01"), text: "تم خصم 75.00 جنيه من بطاقتك رقم 1234 من CARREFOUR MAADI" });
      const [row] = await db.select().from(captureSignals).where(mine(captureSignals));
      expect(row.textRedacted).toContain("CARREFOUR");
      expect(row.textRedacted).not.toContain("1234");
    });

    it("tells the admins when the model's queue is stuck, once an hour", async () => {
      await db.insert(captureAiJobs).values({ userId: owner.userId, userType: "local", deviceId, signalId: 999_001, nextAt: new Date(Date.now() + 3600_000), createdAt: new Date(Date.now() - 10 * 60_000) });
      await stateDel("capture:alert:model-queue");
      expect(await checkModelQueue()).toBe(true);
      await checkModelQueue();
      expect(await adminNotices()).toHaveLength(1);
      await stateDel("capture:alert:model-queue");
      await db.delete(captureAiJobs).where(eq(captureAiJobs.signalId, 999_001));
    });

    it("does not call the queue stuck for a message waiting for its person's next day", async () => {
      const other = { userId: 910_000 + (Date.now() % 80_000), userType: "local" };
      await db.delete(captureAiJobs).where(eq(captureAiJobs.signalId, 999_002));
      await db.insert(captureAiJobs).values({ ...other, deviceId, signalId: 999_002, outcome: "daily_share", nextAt: new Date(Date.now() + 3600_000), createdAt: new Date(Date.now() - 10 * 60_000) });
      await stateDel("capture:alert:model-queue");
      expect(await checkModelQueue()).toBe(false);
      expect(await nudgeCaptureJobs(other)).toBe(1);
      const [job] = await db.select().from(captureAiJobs).where(eq(captureAiJobs.signalId, 999_002));
      expect(job.nextAt.getTime()).toBeGreaterThan(Date.now() + 60_000);
      await db.delete(captureAiJobs).where(eq(captureAiJobs.signalId, 999_002));
    });

    it("tells the admins once a day when 70% of the day's reading money is used", async () => {
      const at = new Date("2044-05-03T09:00:00Z");
      const key = "capture:alert:capture-budget:2044-05-03";
      await stateDel(key);
      await db.insert(captureAiDays).values({ day: "2044-05-03", costUsd: "34.00000000", freeCostUsd: "20.00000000" });
      try {
        expect(await checkCaptureBudget(at)).toBe(false);
        // 28 of the free plan's 40 dollars.
        await db.update(captureAiDays).set({ freeCostUsd: "28.00000000" }).where(eq(captureAiDays.day, "2044-05-03"));
        expect(await checkCaptureBudget(at)).toBe(true);
        await checkCaptureBudget(at);
        expect(await adminNotices()).toHaveLength(1);
      } finally {
        await stateDel(key);
        await db.delete(captureAiDays).where(eq(captureAiDays.day, "2044-05-03"));
      }
    });

    it("tells the admins when the breaker stops a bank", async () => {
      expect(await notifyAdmins("اختبار", "تنبيه")).toBeGreaterThanOrEqual(1);
      const [note] = await adminNotices();
      expect(note).toMatchObject({ title: "اختبار", actionUrl: "/admin" });
    });

    it("shows a user's phones, consents and payments without any message text", async () => {
      await send(purchase("signal-tl-01"));
      const timeline = await captureTimeline(owner);
      expect(timeline.devices[0]).toMatchObject({ id: deviceId, platform: "android" });
      expect(timeline.consents.map((consent) => consent.scope)).toContain("capture");
      expect(timeline.events[0]).toMatchObject({ status: "recorded", kind: "card_purchase", sourceSlug: "cib" });
      expect(JSON.stringify(timeline)).not.toContain("CARREFOUR");
    });
  });

  it("never lets a Google account with the same id answer, and stops a revoked phone", async () => {
    await send(sms("signal-usd-02", "Your card 1234 was charged USD 7.00 at ZOOM"));
    const [waiting] = await caller.pending();
    const sameIdOtherKind = captureRouter.createCaller({ user: { id: owner.userId, type: "oauth", role: "user", plan: "free", name: "Other" } } as never);
    await expect(sameIdOtherKind.answer({ eventId: waiting.eventId, action: "record", amountEgp: 350 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await sameIdOtherKind.pending()).toHaveLength(0);
    await revokeCaptureDevice(owner, deviceId);
    expect((await post("/api/capture/v1/signals", { signals: [purchase("signal-buy-06")] })).status).toBe(401);
  });

  it("runs the admin's simulated message through the same path into the admin's own ledger", async () => {
    const result = await simulateCaptureMessage(owner, { text: "تم خصم 75 جنيه من بطاقتك رقم 4321 عند SPINNEYS", sender: "CIB", channel: "sms" });
    expect(result.admission).toEqual({ result: "queued", reason: null });
    expect(result.reading?.facts).toMatchObject({ status: "completed", amount: { value: 75 } });
    expect(result.ledger).toMatchObject({ type: "expense", amount: "75.00", description: "شراء · SPINNEYS · البنك التجاري الدولي" });
    expect(result.redacted).not.toContain("4321");
    // A message the phone would never send is shown as such.
    expect((await simulateCaptureMessage(owner, { text: "هتيجي امتى النهارده؟", sender: "CIB", channel: "sms" })).admission).toEqual({ result: "ignored", reason: "no_keyword" });
    expect(await db.select().from(captureDevices).where(and(mine(captureDevices), eq(captureDevices.installationId, "admin-message-simulator")))).toHaveLength(1);
  });

  it("tells phones to go on keeping messages while it is closed or waits for a new yes, and to stop after a no", async () => {
    const config = async () => (await app.request("/api/capture/v1/config", { headers: { "x-capture-device": token } })).json();
    expect(await config()).toMatchObject({ enabled: true, keep: true });
    await setting("capture_enabled", "false");
    expect(await config()).toMatchObject({ enabled: false, keep: true });
    await setting("capture_enabled", "true");
    // The person agreed to an earlier text: nothing is taken before they agree to today's.
    await db.update(captureConsents).set({ textVersion: "2026-01-01" }).where(mine(captureConsents));
    expect((await post("/api/capture/v1/signals", { signals: [purchase("signal-old-yes")] })).status).toBe(403);
    expect(await config()).toMatchObject({ enabled: false, keep: true });
    await setCaptureConsent(owner, "ai_reading", false, CAPTURE_CONSENT_TEXT_VERSION);
    expect(await config()).toMatchObject({ enabled: false, keep: false });
  });

  it("refuses without consent, while switched off, and without a device token", async () => {
    await setCaptureConsent(owner, "capture", false, CAPTURE_CONSENT_TEXT_VERSION);
    expect((await post("/api/capture/v1/signals", { signals: [purchase("signal-buy-07")] })).status).toBe(403);
    await setting("capture_enabled", "false");
    expect((await post("/api/capture/v1/signals", { signals: [purchase("signal-buy-08")] })).status).toBe(503);
    expect((await post("/api/capture/v1/signals", { signals: [purchase("signal-buy-09")] }, "cap_unknown")).status).toBe(401);
    const config = await (await app.request("/api/capture/v1/config", { headers: { "x-capture-device": token } })).json();
    expect(config).toMatchObject({ enabled: false, consent: { capture: false }, gate: { schema: 2 } });
    expect(config.gate.keywords).toContain("تحويل");
  });
});
