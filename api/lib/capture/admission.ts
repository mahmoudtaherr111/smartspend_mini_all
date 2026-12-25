/** Capture-only budget and capacity reservations, serialized across replicas by a short MySQL row lock. */
import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { and, count, eq, gt, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { captureAiAccounts, captureAiDays, captureAiReservations, captureUsage, localUsers, users } from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { businessDateKey } from "../app-time";

const requestSchema = z.strictObject({
  userId: z.number().int().positive(), userType: z.enum(["oauth", "local"]),
  tokens: z.number().int().min(1).max(12000), costUsd: z.number().positive().max(100),
  dailyCapUsd: z.number().positive().max(100000),
  /** On a free person's call: what the free plan may spend of the day, so its use never stops paying people's messages. */
  freeDailyCapUsd: z.number().positive().max(100000).optional(),
  /** Messages of one person read in a Cairo day (0 = no limit): nobody's phone uses up what everybody shares. */
  dailyReads: z.number().int().min(0).max(100000).optional(),
  /** The message (its signal): asked of two models, it is still one of the day's. */
  signalId: z.number().int().positive().optional(),
  /** A past message from an inbox import: counted apart, so a backlog never holds back what the person pays today. */
  imported: z.boolean().optional(),
  /** The plan's payments a month (0 = no limit): past them, a free person's messages use half of the free share only. */
  monthlyPayments: z.number().int().min(0).max(1_000_000).optional(),
  monthlyTokens: z.number().int().min(0).max(2_000_000_000),
  concurrency: z.number().int().min(1).max(1000),
});
export type CaptureAdmissionRequest = z.infer<typeof requestSchema>;
export type CaptureReservation = { id: string; userId: number; userType: "oauth" | "local"; free?: boolean };
export type CaptureAdmission = { ok: true; reservation: CaptureReservation; /** The day's cost with this call in it. */ dayUsd: number; /** Free people's part of it, on a free person's call. */ freeDayUsd?: number }
  | { ok: false; reason: "capacity" | "daily_share" | "monthly_budget" | "gone" }
  | { ok: false; reason: "daily_cap"; /** What ended: the day's whole ceiling, the free plan's share, or the half of that share past messages may use. */ ended: "day" | "free" | "waiting" };

/** What imports of past messages, and people past their plan's month, may use of the free share: the rest is for today's payments of those still inside it. */
const WAITING_SHARE = 0.5;

/**
 * The person's messages read in a Cairo day, live ones and imported ones each on their own. An answered call counts,
 * whatever it said; one the provider never answered is not the person's use.
 */
export async function readsOfDay(owner: { userId: number; userType: string }, imported: boolean, now = new Date(), reader: Pick<ReturnType<typeof getDb>, "select"> = getDb(), exceptSignalId?: number): Promise<number> {
  const day = businessDateKey(now), row = captureAiReservations;
  const [{ reads }] = await reader.select({ reads: sql<number>`COUNT(DISTINCT COALESCE(${row.signalId}, ${row.id}))` }).from(row)
    .where(and(eq(row.userId, owner.userId), eq(row.userType, owner.userType), eq(row.period, day.slice(0, 7)), eq(row.day, day), eq(row.imported, imported),
      ne(row.status, "uncertain"), gt(row.tokens, 0), ...(exceptSignalId ? [or(isNull(row.signalId), ne(row.signalId, exceptSignalId))] : [])));
  return Number(reads);
}

/** No provider or external I/O is permitted inside this transaction. Pending/expired calls retain their cost. */
export async function reserveCaptureCall(input: CaptureAdmissionRequest, now = new Date()): Promise<CaptureAdmission> {
  const request = requestSchema.parse(input);
  const day = businessDateKey(now), period = day.slice(0, 7);
  const cost = new Decimal(request.costUsd).toDecimalPlaces(8, Decimal.ROUND_CEIL);
  return getDb().transaction(async (tx) => {
    const userTable = request.userType === "oauth" ? users : localUsers;
    const [alive] = await tx.select({ id: userTable.id }).from(userTable).where(eq(userTable.id, request.userId)).for("update");
    if (!alive) return { ok: false, reason: "gone" } as const;
    // Every reservation and settlement locks the same day's row first, then the user's period, then the reservation.
    await tx.insert(captureAiDays).values({ day }).onDuplicateKeyUpdate({ set: { day } });
    const [daily] = await tx.select().from(captureAiDays).where(eq(captureAiDays.day, day)).for("update");
    const [{ active }] = await tx.select({ active: count() }).from(captureAiReservations)
      .where(and(eq(captureAiReservations.status, "reserved"), gt(captureAiReservations.leaseUntil, now)));
    if (active >= request.concurrency) return { ok: false, reason: "capacity" } as const;
    if (new Decimal(daily.costUsd).plus(cost).gt(request.dailyCapUsd)) return { ok: false, reason: "daily_cap", ended: "day" } as const;
    if (request.dailyReads && await readsOfDay(request, request.imported ?? false, now, tx, request.signalId) >= request.dailyReads) return { ok: false, reason: "daily_share" } as const;
    const free = request.freeDailyCapUsd !== undefined;
    if (free) {
      let waits = request.imported === true;
      if (!waits && request.monthlyPayments) {
        const [usage] = await tx.select({ reserved: captureUsage.reserved }).from(captureUsage)
          .where(and(eq(captureUsage.userId, request.userId), eq(captureUsage.userType, request.userType), eq(captureUsage.period, period)));
        waits = (usage?.reserved ?? 0) >= request.monthlyPayments;
      }
      const share = new Decimal(request.freeDailyCapUsd!).times(waits ? WAITING_SHARE : 1);
      if (new Decimal(daily.freeCostUsd).plus(cost).gt(share)) return { ok: false, reason: "daily_cap", ended: waits ? "waiting" : "free" } as const;
    }
    const mine = and(eq(captureAiAccounts.userId, request.userId), eq(captureAiAccounts.userType, request.userType), eq(captureAiAccounts.period, period));
    await tx.insert(captureAiAccounts).values({ userId: request.userId, userType: request.userType, period }).onDuplicateKeyUpdate({ set: { period } });
    const [account] = await tx.select().from(captureAiAccounts).where(mine).for("update");
    if (request.monthlyTokens > 0 && account.tokens + request.tokens > request.monthlyTokens) return { ok: false, reason: "monthly_budget" } as const;
    const reservation = { id: randomUUID(), userId: request.userId, userType: request.userType, free };
    await tx.insert(captureAiReservations).values({ id: reservation.id, userId: request.userId, userType: request.userType, day, period, tokens: request.tokens, costUsd: cost.toFixed(8),
      signalId: request.signalId ?? null, imported: request.imported ?? false, leaseUntil: new Date(now.getTime() + 60_000) });
    await tx.update(captureAiDays).set({
      costUsd: new Decimal(daily.costUsd).plus(cost).toFixed(8),
      ...(free ? { freeCostUsd: new Decimal(daily.freeCostUsd).plus(cost).toFixed(8) } : {}),
    }).where(eq(captureAiDays.day, day));
    await tx.update(captureAiAccounts).set({ tokens: account.tokens + request.tokens }).where(mine);
    return { ok: true, reservation, dayUsd: new Decimal(daily.costUsd).plus(cost).toNumber(),
      ...(free ? { freeDayUsd: new Decimal(daily.freeCostUsd).plus(cost).toNumber() } : {}) } as const;
  });
}

/**
 * Unknown usage keeps its cost in the day's shared money, since the provider may bill it, and gives the person's
 * tokens back: a provider that does not answer never uses up somebody's month. Settling twice or as another owner changes nothing.
 */
export async function settleCaptureCall(reservation: CaptureReservation, actual: { tokens: number; costUsd: number } | null): Promise<void> {
  if (actual && (!Number.isInteger(actual.tokens) || actual.tokens < 0 || !Number.isFinite(actual.costUsd) || actual.costUsd < 0)) throw new Error("invalid_capture_usage");
  const scope = and(eq(captureAiReservations.id, reservation.id), eq(captureAiReservations.userId, reservation.userId), eq(captureAiReservations.userType, reservation.userType));
  const [seen] = await getDb().select().from(captureAiReservations).where(scope);
  if (!seen) return;
  await getDb().transaction(async (tx) => {
    const [daily] = await tx.select().from(captureAiDays).where(eq(captureAiDays.day, seen.day)).for("update");
    const mine = and(eq(captureAiAccounts.userId, reservation.userId), eq(captureAiAccounts.userType, reservation.userType), eq(captureAiAccounts.period, seen.period));
    const [account] = await tx.select().from(captureAiAccounts).where(mine).for("update");
    const [row] = await tx.select().from(captureAiReservations).where(scope).for("update");
    if (!daily || !account || !row || row.status !== "reserved") return;
    if (actual) {
      const cost = new Decimal(actual.costUsd).toDecimalPlaces(8, Decimal.ROUND_CEIL);
      await tx.update(captureAiDays).set({
        costUsd: new Decimal(daily.costUsd).minus(row.costUsd).plus(cost).toFixed(8),
        ...(reservation.free ? { freeCostUsd: new Decimal(daily.freeCostUsd).minus(row.costUsd).plus(cost).toFixed(8) } : {}),
      }).where(eq(captureAiDays.day, row.day));
      await tx.update(captureAiAccounts).set({ tokens: account.tokens - row.tokens + actual.tokens }).where(mine);
      await tx.update(captureAiReservations).set({ tokens: actual.tokens, costUsd: cost.toFixed(8), status: "settled" }).where(scope);
    } else {
      await tx.update(captureAiAccounts).set({ tokens: Math.max(account.tokens - row.tokens, 0) }).where(mine);
      await tx.update(captureAiReservations).set({ status: "uncertain" }).where(scope);
    }
  });
}
