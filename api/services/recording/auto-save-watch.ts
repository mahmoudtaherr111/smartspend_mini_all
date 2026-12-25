/**
 * How often people change what was saved without asking them. An entry edited where it matters or deleted within a day
 * of its automatic save marks its reading once; the share of marked readings is on the console, and the hourly
 * `auto-save-watch` job tells the admins when it passes the number they set, or turns automatic saving off when they set
 * a number for that too.
 */
import { and, eq, gte, sql } from "drizzle-orm";
import { movementOf, movementOfDirection } from "../../../contracts/ledger-movement";
import { classificationLogs, systemSettings } from "../../../db/schema";
import { createLogger } from "../../lib/log";
import { getSystemSettings, invalidateSettingsCache } from "../../lib/settings-cache";
import { getDb } from "../../queries/connection";
import { notifyAdmins } from "../admin-alerts";

const log = createLogger("recording.auto-save-watch");
const DAY_MS = 86_400_000;
/** Below this many automatic saves in a day a share says nothing. */
const MIN_SAVES = 100;

/** SQL: the reading was clean enough to save, and its reader saves without asking (a live call and the admin's trial do not). */
const savedWithoutAsking = sql`(${classificationLogs.decision} = 'auto_save'
  AND JSON_EXTRACT(${classificationLogs.reasoningTraceLight}, '$.asksBeforeSaving', '$.clarificationSuppressed') IS NULL)`;

/** SQL: the reading was saved without asking and then changed within a day. */
export const changedAfterAutoSave = sql`(${savedWithoutAsking}
  AND JSON_EXTRACT(${classificationLogs.reasoningTraceLight}, '$.changedAfterSave') IS NOT NULL)`;

/** Never fails the edit it follows. */
export async function noteAutoSavedChange(
  owner: { userId: number; userType: string },
  classificationLogId: number | null | undefined,
  change: "edited" | "deleted",
  now = new Date(),
): Promise<void> {
  if (!classificationLogId) return;
  try {
    await getDb()
      .update(classificationLogs)
      .set({ reasoningTraceLight: sql`JSON_SET(COALESCE(${classificationLogs.reasoningTraceLight}, JSON_OBJECT()), '$.changedAfterSave', ${change})` })
      .where(and(
        eq(classificationLogs.id, classificationLogId),
        eq(classificationLogs.userId, owner.userId),
        eq(classificationLogs.userType, owner.userType),
        savedWithoutAsking,
        gte(classificationLogs.createdAt, new Date(now.getTime() - DAY_MS)),
      ));
  } catch (err) {
    log.warn({ err, event: "auto_save_watch.note_failed", userId: owner.userId, userType: owner.userType }, "A changed automatic save was not counted");
  }
}

interface StoredEntry {
  amount: string | number;
  type: string;
  category: string;
  subCategory: string | null;
  date: Date;
  movement: "in" | "out" | null;
  movementKind: string | null;
}
type EntryEdit = {
  amount?: number; type?: string; refund?: boolean; direction?: string; movementKind?: string; category?: string; subCategory?: string; date?: Date;
};

/** An edit of what the reading decided; a new description or wallet is no sign of a wrong reading. */
export function changesReading(before: StoredEntry, edit: EntryEdit): boolean {
  // A row of before directions and kinds were kept says nothing about the reading.
  const [moved, nowMoves] = [movementOf(before), movementOfDirection(edit.direction)];
  const cents = (value: string | number) => Math.round(Math.abs(Number(value)) * 100);
  return (edit.amount !== undefined && cents(edit.amount) !== cents(before.amount)) ||
    (edit.type !== undefined && edit.type !== before.type) ||
    (moved !== null && nowMoves !== null && nowMoves !== moved) ||
    (before.movementKind !== null && edit.movementKind !== undefined && edit.movementKind !== before.movementKind) ||
    (edit.refund !== undefined && edit.refund !== (before.type === "expense" && Number(before.amount) < 0)) ||
    (edit.category !== undefined && edit.category !== before.category) ||
    (edit.subCategory !== undefined && edit.subCategory !== (before.subCategory ?? "")) ||
    (edit.date !== undefined && Math.abs(edit.date.getTime() - before.date.getTime()) >= DAY_MS / 2);
}

export async function autoSaveChanges(since: Date): Promise<{ saved: number; changed: number }> {
  const [row] = await getDb()
    .select({ saved: sql<number>`COUNT(*)`, changed: sql<number>`COALESCE(SUM(${changedAfterAutoSave}), 0)` })
    .from(classificationLogs)
    .where(and(gte(classificationLogs.createdAt, since), savedWithoutAsking));
  return { saved: Number(row?.saved ?? 0), changed: Number(row?.changed ?? 0) };
}

const percentOf = (value: string | undefined): number => {
  const percent = Number(value);
  return Number.isFinite(percent) && percent > 0 ? percent : 0;
};

/** The last 24 hours, or since automatic saving was turned on when that is later: what led to a stop is not counted again. */
async function watchedSince(now: Date): Promise<Date> {
  const [row] = await getDb().select({ changedAt: systemSettings.updatedAt }).from(systemSettings).where(eq(systemSettings.key, "understanding_auto_save"));
  return new Date(Math.max(now.getTime() - DAY_MS, row?.changedAt?.getTime() ?? 0));
}

export async function watchAutoSave(now = new Date()): Promise<"off" | "few" | "fine" | "alerted" | "stopped"> {
  const settings = await getSystemSettings();
  if (settings.understanding_auto_save !== "true") return "off";
  const { saved, changed } = await autoSaveChanges(await watchedSince(now));
  if (saved < MIN_SAVES) return "few";
  const percent = (changed / saved) * 100;
  const found = `الناس عدّلت أو مسحت ${changed} من ${saved} عملية اتحفظت لوحدها في آخر 24 ساعة (${percent.toFixed(1)}%).`;

  const stopAt = percentOf(settings.understanding_auto_save_stop_percent);
  if (stopAt && percent >= stopAt) {
    await getDb().insert(systemSettings).values({ key: "understanding_auto_save", value: "false" }).onDuplicateKeyUpdate({ set: { value: "false" } });
    invalidateSettingsCache();
    log.warn({ event: "auto_save_watch.stopped", saved, changed }, "Automatic saving was turned off");
    await notifyAdmins("الحفظ التلقائي اتقفل", `${found} التطبيق بقى يعرض كل عملية قبل الحفظ. شغّله تاني من إعدادات التسجيل لما السبب يتصلح.`);
    return "stopped";
  }
  const alertAt = percentOf(settings.understanding_auto_save_alert_percent);
  if (alertAt && percent >= alertAt) {
    await notifyAdmins("تعديلات كتير على الحفظ التلقائي", `${found} راجع القراءات من صفحة التصنيف.`, "auto-save-changes", DAY_MS / 1000);
    return "alerted";
  }
  return "fine";
}
