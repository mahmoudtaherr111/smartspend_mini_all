/**
 * Looking after a user's capture (decision 0034): the health each phone reports and the notice when one stops
 * capturing, and deleting what capture keeps about the user.
 */
import { and, asc, eq, gt, inArray, isNull, notInArray, sql } from "drizzle-orm";
import {
  captureAiJobs,
  captureConsents,
  captureDevices,
  captureEvents,
  captureQuestions,
  captureSamples,
  captureMarkers,
  captureMemory,
  captureSignals,
  captureUserPairs,
  inAppNotifications,
} from "../../../db/schema";
import { notificationType } from "../../../contracts/notification-types";
import type { CaptureHeartbeat } from "../../../contracts/capture-intake";
import { getDb } from "../../queries/connection";
import { createLogger } from "../log";
import { captureConsentsOf } from "./consent";
import type { CaptureDevice, CaptureOwner } from "./devices";
import { optionalCaptureTables } from "./schema-state";
import { WALLET_FACT_KINDS } from "./wallet-links";
import { lockLedgerOwner } from "../../services/ledger-writer";
import { schedulerIsStopping } from "../../services/scheduler-lock";

const log = createLogger("capture-care");
const DAY_MS = 24 * 3600 * 1000;
const SILENT_TIME_BUDGET_MS = 5 * 60_000;
const SILENT_PAGE = 500;
/** A phone silent this long, or one that lost notification access, is told about once. */
export const SILENT_AFTER_MS = 2 * DAY_MS;

/** Access granted but the listener not bound for this long: the phone keeps the app asleep. */
const ASLEEP_AFTER_MS = DAY_MS;

const STOPPED_NOTICE = {
  title: "تسجيل رسايل البنك واقف",
  body: "موبايلك بطّل يبعت رسايل البنك. افتح التطبيق من الموبايل ده، وهتلاقي الخطوات في كارت رسايل البنك.",
};

/** In the app and on the phone: a person who does not open the app is the one who does not know. */
async function tellStopped(owner: CaptureOwner): Promise<void> {
  const { destination } = notificationType("bank_capture_stopped");
  await getDb().insert(inAppNotifications).values({ ...owner, ...STOPPED_NOTICE, actionUrl: destination });
  const { sendPushToUser } = await import("../../notification-engine");
  await sendPushToUser(owner.userId, owner.userType, { ...STOPPED_NOTICE, actionUrl: destination, type: "bank_capture_stopped" }).catch((err) =>
    log.warn({ err, event: "capture.stopped_push_failed", userId: owner.userId }, "Pushing the stopped-capture notice failed"));
}

/** Keeps a phone's report; one that lost access, or sleeps, tells its user once, until it reports that it reads again. */
export async function recordHeartbeat(device: CaptureDevice, report: CaptureHeartbeat, now = new Date()): Promise<void> {
  const db = getDb();
  const [row] = await db
    .select({ silentNoticeAt: captureDevices.silentNoticeAt })
    .from(captureDevices)
    .where(and(eq(captureDevices.id, device.deviceId), eq(captureDevices.userId, device.userId), eq(captureDevices.userType, device.userType)));
  if (!row) return;
  const asleep = Boolean(report.listenerSeenAt) && now.getTime() - Date.parse(report.listenerSeenAt!) > ASLEEP_AFTER_MS;
  const reading = report.access && !asleep;
  const tell = !reading && !row.silentNoticeAt;
  await db
    .update(captureDevices)
    .set({
      lastHeartbeatAt: now,
      lastSeenAt: now,
      health: report,
      silentNoticeAt: reading ? null : tell ? now : row.silentNoticeAt,
      ...(report.appVersion ? { appVersion: report.appVersion } : {}),
    })
    .where(eq(captureDevices.id, device.deviceId));
  if (tell) await tellStopped({ userId: device.userId, userType: device.userType });
}

/**
 * Tells the user once about each active Android phone that has not reported for two days (the app was removed, or the
 * system stopped it), while they still consent to capture. Pages through all due devices within a time budget.
 */
export async function runSilentDevices(now = new Date()): Promise<{ told: number; failed: number; remaining: number }> {
  const before = new Date(now.getTime() - SILENT_AFTER_MS);
  const deadline = Date.now() + SILENT_TIME_BUDGET_MS;
  const dueFilter = and(
    isNull(captureDevices.revokedAt),
    isNull(captureDevices.silentNoticeAt),
    eq(captureDevices.platform, "android"),
    sql`COALESCE(${captureDevices.lastHeartbeatAt}, ${captureDevices.lastSeenAt}, ${captureDevices.createdAt}) < ${before}`,
  );
  let told = 0;
  let failed = 0;
  let after = 0;
  let stoppedEarly = false;

  for (;;) {
    if (schedulerIsStopping() || Date.now() >= deadline) {
      stoppedEarly = true;
      break;
    }
    const silent = await getDb()
      .select({ id: captureDevices.id, userId: captureDevices.userId, userType: captureDevices.userType })
      .from(captureDevices)
      .where(and(dueFilter, gt(captureDevices.id, after)))
      .orderBy(asc(captureDevices.id))
      .limit(SILENT_PAGE);
    if (silent.length === 0) break;
    after = silent[silent.length - 1].id;

    for (const device of silent) {
      const owner = { userId: device.userId, userType: device.userType };
      try {
        await getDb().update(captureDevices).set({ silentNoticeAt: now }).where(eq(captureDevices.id, device.id));
        if (!(await captureConsentsOf(owner)).capture) continue;
        await tellStopped(owner);
        told++;
      } catch (err) {
        failed++;
        log.warn({ err, event: "capture.silent_device_failed", deviceId: device.id }, "Could not notify silent capture device");
      }
    }
    if (silent.length < SILENT_PAGE) break;
  }

  let remaining = 0;
  if (stoppedEarly) {
    const [row] = await getDb()
      .select({ total: sql<number>`COUNT(*)` })
      .from(captureDevices)
      .where(and(dueFilter, gt(captureDevices.id, after)));
    remaining = Number(row?.total ?? 0);
  }
  if (told > 0 || failed > 0 || remaining > 0) {
    log.info({ event: "capture.silent_devices", told, failed, remaining }, "Users told their phone stopped capturing");
  }
  return { told, failed, remaining };
}

/**
 * Deletes what capture keeps about the user and stops it on every phone: the signals and their texts, the model's
 * queue, the memory, the pairs, the ignore lists and the payments still waiting. Answered payments stay as tombstones
 * without card, account, merchant or balance, so a late message does not bring one back, and the month's count stays.
 * The ledger is the user's and is not touched. Phones stop at their next request: the consent is gone (403).
 */
export async function deleteMyCaptureData(owner: CaptureOwner): Promise<{ signals: number; waiting: number }> {
  const scope = <T extends { userId: unknown; userType: unknown }>(table: T) =>
    and(eq(table.userId as never, owner.userId), eq(table.userType as never, owner.userType));
  let signals = 0;
  let waiting = 0;
  await getDb().transaction(async (tx) => {
      await lockLedgerOwner(tx, owner, "NOT_FOUND");
    await tx.delete(captureAiJobs).where(scope(captureAiJobs));
      const optional = await optionalCaptureTables(tx);
      if (optional.has("capture_questions")) await tx.delete(captureQuestions).where(scope(captureQuestions));
      if (optional.has("capture_samples")) await tx.delete(captureSamples).where(scope(captureSamples));
    const [removed] = await tx.delete(captureSignals).where(scope(captureSignals));
    signals = Number((removed as { affectedRows?: number }).affectedRows ?? 0);
      const [open] = await tx.delete(captureEvents).where(and(scope(captureEvents), inArray(captureEvents.status, ["review", "held", "waiting"])));
    waiting = Number((open as { affectedRows?: number }).affectedRows ?? 0);
    await tx
      .update(captureEvents)
      .set({ cardSuffix: null, accountSuffix: null, merchantKey: null, balanceAfter: null, reading: null })
      .where(scope(captureEvents));
    await tx.delete(captureMemory).where(scope(captureMemory));
    await tx.delete(captureUserPairs).where(scope(captureUserPairs));
      await tx.delete(captureMarkers).where(and(scope(captureMarkers), notInArray(captureMarkers.kind, [...WALLET_FACT_KINDS])));
    const now = new Date();
    await tx.update(captureDevices).set({ revokedAt: now }).where(and(scope(captureDevices), isNull(captureDevices.revokedAt)));
    await tx.update(captureConsents).set({ revokedAt: now }).where(and(scope(captureConsents), isNull(captureConsents.revokedAt)));
  });
  log.info({ event: "capture.my_data_deleted", userId: owner.userId, signals, waiting }, "A user deleted their capture data");
  return { signals, waiting };
}

