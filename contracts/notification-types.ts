/**
 * Every kind of notification the app sends, and where opening it takes the user. The server stores the destination
 * with the bell item and sends it with the push; the bell, the notification page and the service worker open it
 * through `resolveNotificationTarget`, which also repairs destinations stored before this map existed.
 */

export type NotificationKind = "budget" | "plan" | "subscription" | "reminder" | "security" | "general";

/**
 * The switches a person has for pushes (Settings › Notifications, one profile preference each, see
 * `notificationPreference`). Offers and news are off until they are chosen. A type without a switch is about the person's own account and always arrives.
 */
export const NOTIFICATION_SWITCH_DEFAULTS = { budgets: true, payments: true, daily: true, offers: false } as const;

export type NotificationSwitch = keyof typeof NOTIFICATION_SWITCH_DEFAULTS;

export interface NotificationTypeInfo {
  kind: NotificationKind;
  /** The switch that stops its push; none for what always arrives. */
  switch?: NotificationSwitch;
  /** Sent right away even during quiet hours (22:00-09:00 Cairo). */
  urgent?: true;
  /** Where opening it goes: always a page that shows what the notification is about. */
  destination: string;
}

/** The notification center: the destination of anything without a better one. */
export const NOTIFICATION_CENTER_PATH = "/notifications";

const STATS_BUDGETS = "/dashboard?tab=stats#budget";

export const NOTIFICATION_TYPES = {
  budget_near_limit: { kind: "budget", destination: STATS_BUDGETS, switch: "budgets" },
  budget_category_exceeded: { kind: "budget", destination: STATS_BUDGETS, switch: "budgets" },
  budget_exceeded: { kind: "budget", destination: STATS_BUDGETS, switch: "budgets" },
  subscription_ending: { kind: "subscription", destination: "/pro" },
  pro_conversion_streak: { kind: "subscription", destination: "/pro", switch: "offers" },
  inactivity_reminder: { kind: "reminder", destination: "/dashboard?tab=record", switch: "daily" },
  dormant_reactivation: { kind: "reminder", destination: "/dashboard?tab=record", switch: "daily" },
  coach_reminder: { kind: "plan", destination: "/calendar", switch: "payments" },
  commitment_due: { kind: "reminder", destination: "/commitments", switch: "payments" },
  bank_capture_stopped: { kind: "reminder", destination: "/more/capture", urgent: true },
  voice_line_free: { kind: "reminder", destination: "/ai", urgent: true },
  biometric_suggestion: { kind: "security", destination: "/settings/security?highlight=biometric", urgent: true },
  account_security: { kind: "security", destination: "/settings/security", urgent: true },
  manual_scheduled: { kind: "general", destination: NOTIFICATION_CENTER_PATH, switch: "offers" },
  admin_broadcast: { kind: "general", destination: NOTIFICATION_CENTER_PATH, switch: "offers" },
  /** A message from the team about the service itself (an outage, a change that touches the account). */
  service_notice: { kind: "general", destination: NOTIFICATION_CENTER_PATH, urgent: true },
} as const satisfies Record<string, NotificationTypeInfo>;

export type NotificationType = keyof typeof NOTIFICATION_TYPES;

export function notificationType(type: string): NotificationTypeInfo {
  return (NOTIFICATION_TYPES as Record<string, NotificationTypeInfo>)[type] ?? {
    kind: "general",
    destination: NOTIFICATION_CENTER_PATH,
  };
}

/** Whether a notification must be sent right away, even during quiet hours (22:00-09:00 Cairo). */
export function isUrgentNotificationType(type: string): boolean {
  if (notificationType(type).urgent) return true;
  if (type.startsWith("expense_receipt") || type === "support_reply") return true;
  return type.includes("security") || type.includes("auth") || type.includes("biometric");
}

/** Whether a non-urgent notification counts toward the per-user daily reminder push cap. */
export function isDailyCappedReminderType(type: string): boolean {
  if (isUrgentNotificationType(type)) return false;
  return notificationType(type).kind === "reminder";
}

/** The profile preference a switch is saved as: `notifyBudgets`, `notifyOffers` and so on. */
export const notificationPreference = (name: NotificationSwitch): string => `notify${name[0]!.toUpperCase()}${name.slice(1)}`;

/** Whether a person with these profile preferences gets the push of this type. */
export function notificationAllowed(preferences: unknown, type: string): boolean {
  const name = notificationType(type).switch;
  if (!name) return true;
  let stored = preferences;
  if (typeof stored === "string") {
    try {
      stored = JSON.parse(stored);
    } catch {
      stored = null;
    }
  }
  const chosen = (stored as Record<string, unknown> | null)?.[notificationPreference(name)];
  return typeof chosen === "boolean" ? chosen : NOTIFICATION_SWITCH_DEFAULTS[name];
}

/** Destinations written before the map, as they are stored in old bell items and sent in old pushes. */
const LEGACY_DESTINATIONS: Record<string, string> = {
  "/": NOTIFICATION_CENTER_PATH,
  "/#budget": STATS_BUDGETS,
  "/settings/security?highlight=1": NOTIFICATION_TYPES.biometric_suggestion.destination,
  "/settings?tab=passkeys": NOTIFICATION_TYPES.biometric_suggestion.destination,
};

/**
 * The page a stored or pushed destination opens. Only paths inside the app are followed; anything else, empty or
 * unknown goes to the notification center, never to a dead end or another site.
 */
export function resolveNotificationTarget(actionUrl: string | null | undefined): string {
  const raw = String(actionUrl ?? "").trim();
  if (!raw.startsWith("/") || raw.startsWith("//")) return NOTIFICATION_CENTER_PATH;
  return LEGACY_DESTINATIONS[raw] ?? raw;
}

/** What a stored bell item is about, read from its destination (the table keeps no type). */
export function notificationKindOf(actionUrl: string | null | undefined): NotificationKind {
  const target = resolveNotificationTarget(actionUrl);
  const types = (Object.values(NOTIFICATION_TYPES) as NotificationTypeInfo[]).filter(
    (info) => info.destination !== NOTIFICATION_CENTER_PATH,
  );
  const exact = types.find((info) => info.destination === target);
  if (exact) return exact.kind;
  // Same page, other details (an admin link to /pro?ref=…): the page's kind, when only one kind opens it.
  const path = target.split(/[?#]/)[0];
  const kinds = new Set(types.filter((info) => info.destination.split(/[?#]/)[0] === path).map((info) => info.kind));
  return kinds.size === 1 ? [...kinds][0] : "general";
}
