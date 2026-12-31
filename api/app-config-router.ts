import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import { inAppNotifications } from "../db/schema";
import { ADMIN_ALERT_URL } from "./services/admin-alerts";
import { businessDateKey } from "./lib/app-time";
import { env } from "./lib/env";
import { aiSwitchesOff } from "./lib/feature-switches";
import { ledgerVersion } from "./lib/ledger-version";
import { getSystemSettings } from "./lib/settings-cache";
import { publicProcedure, router } from "./middleware";
import { db } from "./queries/connection";

const PERSONAL_INBOX_WINDOW = 50;
const ADMIN_INBOX_WINDOW = 30;

async function countUnreadInWindow(scope: ReturnType<typeof and>, limit: number): Promise<number> {
  const latest = db
    .select({ isRead: inAppNotifications.isRead })
    .from(inAppNotifications)
    .where(scope)
    .orderBy(desc(inAppNotifications.createdAt))
    .limit(limit)
    .as("latest_notifications");
  const [row] = await db
    .select({ count: sql<number>`COALESCE(SUM(CASE WHEN ${latest.isRead} = false THEN 1 ELSE 0 END), 0)` })
    .from(latest);
  return Number(row?.count ?? 0);
}

async function unreadNotificationCount(user: { id: number; type: string; role?: string | null }): Promise<number> {
  const ownerScope = and(
    eq(inAppNotifications.userId, user.id),
    eq(inAppNotifications.userType, user.type),
  );
  const personalScope = and(
    ownerScope,
    or(isNull(inAppNotifications.actionUrl), ne(inAppNotifications.actionUrl, ADMIN_ALERT_URL)),
  );
  if (user.role !== "admin") {
    return countUnreadInWindow(personalScope, PERSONAL_INBOX_WINDOW);
  }
  const adminScope = and(ownerScope, eq(inAppNotifications.actionUrl, ADMIN_ALERT_URL));
  const [personalUnread, adminUnread] = await Promise.all([
    countUnreadInWindow(personalScope, PERSONAL_INBOX_WINDOW),
    countUnreadInWindow(adminScope, ADMIN_INBOX_WINDOW),
  ]);
  return personalUnread + adminUnread;
}

export const appConfigRouter = router({
  // What a client needs before anyone signs in: the oldest build the server still works with, where to update, and
  // what an admin stopped. It is public: it holds nothing about a person, only, for the one signed in, the version of
  // their records and unread notification count, which the app compares when it comes back to know whether anything
  // changed meanwhile.
  get: publicProcedure.query(async ({ ctx }) => {
    const settings = await getSystemSettings();
    return {
      minVersion: {
        android: settings.mobile_min_version_android ?? "",
        ios: settings.mobile_min_version_ios ?? "",
      },
      storeUrl: {
        android: settings.mobile_store_url_android ?? "",
        ios: settings.mobile_store_url_ios ?? "",
      },
      aiOff: aiSwitchesOff(settings),
      // Where someone who cannot sign in writes to; empty when the server has none set.
      support: { email: env.SUPPORT_EMAIL ?? "", whatsapp: env.SUPPORT_WHATSAPP ?? "" },
      // The Cairo day, so no client works out a ledger month from its own clock (golden rule 6).
      today: businessDateKey(),
      ledgerVersion: ctx.user ? await ledgerVersion(ctx.user.type, ctx.user.id) : null,
      unreadNotifications: ctx.user
        ? await unreadNotificationCount({ id: ctx.user.id as number, type: ctx.user.type, role: ctx.user.role })
        : null,
    };
  }),
});
