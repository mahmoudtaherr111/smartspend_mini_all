import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, inArray } from "drizzle-orm";
import { captureAiAccounts, captureAiDays, captureAiReservations, captureUsage, localUsers, users } from "../db/schema";
import { getDb, mysqlPool } from "../api/queries/connection";
import { readsOfDay, reserveCaptureCall, settleCaptureCall, type CaptureAdmissionRequest } from "../api/lib/capture/admission";

const NOW = new Date("2044-04-03T12:00:00Z");
const DAY = "2044-04-03";
const ids = [900001, 900002];
const request: CaptureAdmissionRequest = { userId: ids[0], userType: "local", tokens: 100, costUsd: 0.1, dailyCapUsd: 10, monthlyTokens: 10000, concurrency: 64 };
describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("capture admission against MySQL", () => {
  async function clear() {
    await getDb().delete(captureAiReservations).where(inArray(captureAiReservations.userId, ids));
    await getDb().delete(captureAiAccounts).where(inArray(captureAiAccounts.userId, ids));
    await getDb().delete(captureAiDays).where(inArray(captureAiDays.day, [DAY, "2044-04-04"]));
    await getDb().delete(captureUsage).where(inArray(captureUsage.userId, ids));
    await getDb().delete(localUsers).where(inArray(localUsers.id, ids));
    await getDb().delete(users).where(inArray(users.id, ids));
  }
  beforeEach(async () => {
    await clear();
    await getDb().insert(localUsers).values({ id: ids[0], name: "Synthetic", phone: "01000000001", password: "synthetic-only" });
    await getDb().insert(users).values({ id: ids[0], name: "Synthetic", unionId: "synthetic-capture-admission" });
  });
  afterAll(async () => { await clear(); await mysqlPool.end(); });
  it("admits only one concurrent request when two would exceed the global daily budget", async () => {
    const results = await Promise.all(Array.from({ length: 8 }, () => reserveCaptureCall({ ...request, costUsd: 0.6, dailyCapUsd: 1 }, NOW)));
    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok).every((result) => !result.ok && result.reason === "daily_cap")).toBe(true);
  });
  it("counts the free plan's share from what free people cost, never from what paying people did", async () => {
    const paid = await reserveCaptureCall({ ...request, userType: "oauth", costUsd: 5 }, NOW);
    expect(paid.ok).toBe(true);
    // Paying use alone is past the free share of 2 USD, and free messages are still read.
    const free = { ...request, costUsd: 1.5, freeDailyCapUsd: 2 };
    const first = await reserveCaptureCall(free, NOW);
    if (!first.ok) throw new Error("a free message was refused for what paying people used");
    expect(first).toMatchObject({ dayUsd: 6.5, freeDayUsd: 1.5 });
    expect(await reserveCaptureCall(free, NOW)).toEqual({ ok: false, reason: "daily_cap", ended: "free" });
    expect(await reserveCaptureCall({ ...free, dailyCapUsd: 6.5 }, NOW)).toEqual({ ok: false, reason: "daily_cap", ended: "day" });
    // The share is used up for free people only.
    expect((await reserveCaptureCall({ ...request, userType: "oauth", costUsd: 1.5 }, NOW)).ok).toBe(true);
    // What the call really cost gives the rest of its reservation back.
    await settleCaptureCall(first.reservation, { tokens: 10, costUsd: 0.1 });
    const [day] = await getDb().select().from(captureAiDays).where(eq(captureAiDays.day, DAY));
    expect(Number(day.freeCostUsd)).toBe(0.1);
    expect((await reserveCaptureCall(free, NOW)).ok).toBe(true);
  });
  it("holds one person to their messages a day, at once and without touching another's, and counts no call nobody answered", async () => {
    const mine = { ...request, costUsd: 0.001, dailyReads: 3 };
    const down = await reserveCaptureCall(mine, NOW);
    if (!down.ok) throw new Error("fixture");
    await settleCaptureCall(down.reservation, null);
    const results = await Promise.all(Array.from({ length: 8 }, () => reserveCaptureCall(mine, NOW)));
    expect(results.filter((row) => row.ok)).toHaveLength(3);
    expect(results.filter((row) => !row.ok).every((row) => !row.ok && row.reason === "daily_share")).toBe(true);
    expect((await reserveCaptureCall({ ...mine, userType: "oauth" }, NOW)).ok).toBe(true);
    expect((await reserveCaptureCall(mine, new Date(NOW.getTime() + 86_400_000))).ok).toBe(true);
  });
  it("counts a message asked of two models once, and an import of past messages apart from today's", async () => {
    const mine = { ...request, costUsd: 0.001, dailyReads: 2 };
    for (const signalId of [1, 1, 2, 2]) expect((await reserveCaptureCall({ ...mine, signalId }, NOW)).ok).toBe(true);
    expect(await reserveCaptureCall({ ...mine, signalId: 3 }, NOW)).toEqual({ ok: false, reason: "daily_share" });
    for (const signalId of [11, 12]) expect((await reserveCaptureCall({ ...mine, signalId, imported: true }, NOW)).ok).toBe(true);
    expect(await reserveCaptureCall({ ...mine, signalId: 13, imported: true }, NOW)).toEqual({ ok: false, reason: "daily_share" });
    expect(await readsOfDay(mine, true, NOW)).toBe(2);
  });
  it("leaves half of the free share to today's payments when past messages are imported", async () => {
    const imported = { ...request, costUsd: 0.6, freeDailyCapUsd: 2, imported: true };
    expect((await reserveCaptureCall(imported, NOW)).ok).toBe(true);
    expect(await reserveCaptureCall(imported, NOW)).toEqual({ ok: false, reason: "daily_cap", ended: "waiting" });
    expect((await reserveCaptureCall({ ...imported, imported: false }, NOW)).ok).toBe(true);
  });
  it("gives a person's month back when nobody answered, and keeps the money of the day", async () => {
    for (let n = 0; n < 5; n++) {
      const down = await reserveCaptureCall({ ...request, monthlyTokens: 150 }, NOW);
      if (!down.ok) throw new Error("the month was used up by calls nobody answered");
      await settleCaptureCall(down.reservation, null);
    }
    const [day] = await getDb().select().from(captureAiDays).where(eq(captureAiDays.day, DAY));
    expect(Number(day.costUsd)).toBe(0.5);
  });
  it("leaves half of the free share to people still inside their plan's month", async () => {
    await getDb().insert(captureUsage).values({ userId: ids[0], userType: "local", period: DAY.slice(0, 7), reserved: 50 });
    const past = { ...request, costUsd: 0.6, freeDailyCapUsd: 2, monthlyPayments: 50 };
    expect((await reserveCaptureCall(past, NOW)).ok).toBe(true);
    expect(await reserveCaptureCall(past, NOW)).toEqual({ ok: false, reason: "daily_cap", ended: "waiting" });
    expect((await reserveCaptureCall({ ...past, userType: "oauth" }, NOW)).ok).toBe(true);
  });
  it("shares capacity across independent callers and frees it on settlement", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => reserveCaptureCall({ ...request, concurrency: 2 }, NOW)));
    const allowed = results.filter((row) => row.ok);
    expect(allowed).toHaveLength(2);
    if (allowed[0].ok) await settleCaptureCall(allowed[0].reservation, { tokens: 60, costUsd: 0.03 });
    expect((await reserveCaptureCall({ ...request, concurrency: 2 }, NOW)).ok).toBe(true);
  });
  it("enforces a monthly token budget atomically", async () => {
    const results = await Promise.all(Array.from({ length: 5 }, () => reserveCaptureCall({ ...request, monthlyTokens: 150 }, NOW)));
    expect(results.filter((row) => row.ok)).toHaveLength(1);
    expect(results.filter((row) => !row.ok).every((row) => !row.ok && row.reason === "monthly_budget")).toBe(true);
  });
  it("isolates OAuth and local accounts sharing the same numeric ID", async () => {
    const local = await reserveCaptureCall({ ...request, monthlyTokens: 100 }, NOW);
    const oauth = await reserveCaptureCall({ ...request, userType: "oauth", monthlyTokens: 100 }, NOW);
    expect(local.ok && oauth.ok).toBe(true);
    if (!local.ok) throw new Error("fixture");
    await settleCaptureCall({ ...local.reservation, userType: "oauth" }, { tokens: 0, costUsd: 0 });
    const rows = await getDb().select().from(captureAiAccounts).where(eq(captureAiAccounts.userId, ids[0]));
    expect(rows.map((row) => row.tokens)).toEqual([100, 100]);
  });
  it("settles once even with duplicate callbacks", async () => {
    const result = await reserveCaptureCall(request, NOW); if (!result.ok) throw new Error("fixture");
    await Promise.all(Array.from({ length: 4 }, () => settleCaptureCall(result.reservation, { tokens: 30, costUsd: 0.02 })));
    const [day] = await getDb().select().from(captureAiDays).where(eq(captureAiDays.day, DAY));
    const [user] = await getDb().select().from(captureAiAccounts).where(and(eq(captureAiAccounts.userId, ids[0]), eq(captureAiAccounts.userType, "local")));
    expect(Number(day.costUsd)).toBe(0.02); expect(user.tokens).toBe(30);
  });
  it("retains uncertain charges and releases expired capacity without releasing the money", async () => {
    const first = await reserveCaptureCall({ ...request, concurrency: 1, costUsd: 0.6, dailyCapUsd: 1 }, NOW);
    if (!first.ok) throw new Error("fixture");
    expect(await reserveCaptureCall({ ...request, concurrency: 1 }, NOW)).toEqual({ ok: false, reason: "capacity" });
    expect(await reserveCaptureCall({ ...request, costUsd: 0.6, dailyCapUsd: 1 }, new Date(NOW.getTime() + 61_000))).toEqual({ ok: false, reason: "daily_cap", ended: "day" });
    await settleCaptureCall(first.reservation, null);
    expect(await reserveCaptureCall({ ...request, costUsd: 0.6, dailyCapUsd: 1 }, NOW)).toEqual({ ok: false, reason: "daily_cap", ended: "day" });
  });
  it("does not recreate budget rows after account deletion", async () => {
    await getDb().delete(localUsers).where(eq(localUsers.id, ids[0]));
    expect(await reserveCaptureCall(request, NOW)).toEqual({ ok: false, reason: "gone" });
    const rows = await getDb().select().from(captureAiAccounts).where(eq(captureAiAccounts.userId, ids[0]));
    expect(rows).toHaveLength(0);
  });
});
