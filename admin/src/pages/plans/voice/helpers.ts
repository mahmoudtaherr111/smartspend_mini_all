// Pure helpers of the live-call tab: capacity arithmetic, the voice list, and the per-user exception form. Kept apart
// from the screens so they are tested without a browser.

/** The share of the project's input tokens a minute that seats may use; the server keeps 20% free (admission.ts). */
export const SEAT_SHARE = 0.8;

const toNumber = (value: string | number | null | undefined): number => {
  const parsed = typeof value === "number" ? value : Number(String(value ?? "").trim());
  return Number.isFinite(parsed) ? parsed : 0;
};

/**
 * Calls the project's token quota carries at once: input tokens a minute × 0.8 ÷ what one call reserves. Null when the
 * quota is not set (0 = no token cap), so only the concurrent-calls setting limits.
 */
export function seatsFromTpm(inputTpm: string | number, reservedTpm: string | number): number | null {
  const input = toNumber(inputTpm);
  if (input <= 0) return null;
  return Math.floor((input * SEAT_SHARE) / Math.max(1, toNumber(reservedTpm)));
}

/** What the server will really admit: the smaller of the concurrent-calls cap (0 = none) and the token seats. */
export function effectiveSeats(maxConcurrent: string | number, seats: number | null): number | null {
  const cap = toNumber(maxConcurrent);
  if (cap > 0 && seats !== null) return Math.min(cap, seats);
  if (cap > 0) return cap;
  return seats;
}

/** The ids of a comma or line separated list, trimmed, without blanks or repeats. */
export function parseList(value: string | undefined): string[] {
  const seen = new Set<string>();
  for (const part of String(value ?? "").split(/[\n,،]+/)) {
    const id = part.trim();
    if (id) seen.add(id);
  }
  return [...seen];
}

export const joinVoices = (ids: string[]): string => ids.join(",");

/** Adds a voice at the end of the list (never twice). */
export const addVoice = (ids: string[], id: string): string[] => (ids.includes(id) ? ids : [...ids, id]);

export const removeVoice = (ids: string[], id: string): string[] => ids.filter((entry) => entry !== id);

/** Moves a voice to the front: the first voice is the one a new caller gets. */
export const makeDefaultVoice = (ids: string[], id: string): string[] => (ids.includes(id) ? [id, ...ids.filter((entry) => entry !== id)] : ids);

export const GENDER: Record<string, string> = { female: "ست", male: "راجل", neutral: "محايد" };
export const PITCH: Record<string, string> = { low: "غليظ", medium: "متوسط", high: "رفيع" };

/** The words listed in the vocabulary box. */
export const vocabularyCount = (value: string | undefined): number => parseList(value).length;

// ── Per-user exception ──

export type OverrideRow = {
  enabled: boolean | null;
  extraMinutesMonth: number;
  maxCallSeconds: number | null;
  callsPerDay: number | null;
  dailyCostCapUsd: string | number | null;
  monthlyCostCapUsd: string | number | null;
  monthlyTokenCap: number | null;
  note: string | null;
};

export type OverrideForm = {
  userId: string;
  userType: "local" | "oauth";
  enabled: "plan" | "on" | "off";
  extraMinutesMonth: string;
  maxCallSeconds: string;
  callsPerDay: string;
  dailyCostCapUsd: string;
  monthlyCostCapUsd: string;
  monthlyTokenCap: string;
  note: string;
};

export const EMPTY_OVERRIDE: OverrideForm = {
  userId: "",
  userType: "local",
  enabled: "plan",
  extraMinutesMonth: "",
  maxCallSeconds: "",
  callsPerDay: "",
  dailyCostCapUsd: "",
  monthlyCostCapUsd: "",
  monthlyTokenCap: "",
  note: "",
};

const text = (value: string | number | null | undefined): string => (value === null || value === undefined ? "" : String(Number(value)));

/** The form for a saved exception (a blank field follows the plan). */
export function overrideFormFrom(userType: "local" | "oauth", userId: number, row: OverrideRow | null): OverrideForm {
  if (!row) return { ...EMPTY_OVERRIDE, userType, userId: String(userId) };
  return {
    userId: String(userId),
    userType,
    enabled: row.enabled === null ? "plan" : row.enabled ? "on" : "off",
    extraMinutesMonth: row.extraMinutesMonth ? String(row.extraMinutesMonth) : "",
    maxCallSeconds: text(row.maxCallSeconds),
    callsPerDay: text(row.callsPerDay),
    dailyCostCapUsd: text(row.dailyCostCapUsd),
    monthlyCostCapUsd: text(row.monthlyCostCapUsd),
    monthlyTokenCap: text(row.monthlyTokenCap),
    note: row.note ?? "",
  };
}

export type OverrideInput = {
  userId: number;
  userType: "local" | "oauth";
  enabled: boolean | null;
  extraMinutesMonth: number;
  maxCallSeconds: number | null;
  callsPerDay: number | null;
  dailyCostCapUsd: number | null;
  monthlyCostCapUsd: number | null;
  monthlyTokenCap: number | null;
  note: string | null;
};

type Field = { key: keyof OverrideForm; label: string; max: number; integer: boolean };

// The server's own bounds (api/voice-router.ts adminSetOverride), so a bad value is said here, not as a raw error.
const FIELDS: Field[] = [
  { key: "extraMinutesMonth", label: "دقايق زيادة", max: 100_000, integer: true },
  { key: "maxCallSeconds", label: "أطول مكالمة", max: 7_200, integer: true },
  { key: "callsPerDay", label: "مكالمات في اليوم", max: 1_000, integer: true },
  { key: "dailyCostCapUsd", label: "سقف تكلفة اليوم", max: 1_000, integer: false },
  { key: "monthlyCostCapUsd", label: "سقف تكلفة الشهر", max: 10_000, integer: false },
  { key: "monthlyTokenCap", label: "سقف توكنز الشهر", max: 2_000_000_000, integer: true },
];

/** The call's input from the form, or the first thing wrong with it, in words. A blank field follows the plan. */
export function overrideInputFrom(form: OverrideForm): { ok: true; input: OverrideInput } | { ok: false; error: string } {
  const userId = Number(form.userId.trim());
  if (!Number.isInteger(userId) || userId <= 0) return { ok: false, error: "اكتب رقم المستخدم (رقم صحيح أكبر من صفر)." };
  const values: Record<string, number | null> = {};
  for (const field of FIELDS) {
    const raw = String(form[field.key]).trim();
    if (raw === "") {
      values[field.key] = field.key === "extraMinutesMonth" ? 0 : null;
      continue;
    }
    const value = Number(raw);
    if (!Number.isFinite(value) || value < 0) return { ok: false, error: `«${field.label}» لازم يكون رقم من صفر وأكتر.` };
    if (field.integer && !Number.isInteger(value)) return { ok: false, error: `«${field.label}» لازم يكون رقم صحيح.` };
    if (value > field.max) return { ok: false, error: `«${field.label}» أكبر حاجة مسموحة ${field.max.toLocaleString("en-US")}.` };
    values[field.key] = value;
  }
  const note = form.note.trim();
  if (note.length > 200) return { ok: false, error: "الملاحظة أطول من 200 حرف." };
  return {
    ok: true,
    input: {
      userId,
      userType: form.userType,
      enabled: form.enabled === "plan" ? null : form.enabled === "on",
      extraMinutesMonth: values.extraMinutesMonth ?? 0,
      maxCallSeconds: values.maxCallSeconds,
      callsPerDay: values.callsPerDay,
      dailyCostCapUsd: values.dailyCostCapUsd,
      monthlyCostCapUsd: values.monthlyCostCapUsd,
      monthlyTokenCap: values.monthlyTokenCap,
      note: note || null,
    },
  };
}

/** True when the exception changes nothing (every field follows the plan and no minutes are added). */
export function overrideIsEmpty(input: OverrideInput): boolean {
  return (
    input.enabled === null &&
    input.extraMinutesMonth === 0 &&
    input.maxCallSeconds === null &&
    input.callsPerDay === null &&
    input.dailyCostCapUsd === null &&
    input.monthlyCostCapUsd === null &&
    input.monthlyTokenCap === null
  );
}

/** «local:31» (the person's address in the console) as an id and type; undefined when it is not one. */
export function parsePerson(value: string | null | undefined): { type: "local" | "oauth"; id: number } | undefined {
  const match = /^(local|oauth):(\d+)$/.exec(value ?? "");
  return match ? { type: match[1] as "local" | "oauth", id: Number(match[2]) } : undefined;
}

// ── Words and numbers ──

/** 195 seconds as «3:15»; the length of a call. */
export function clock(seconds: number | null | undefined): string {
  const total = Math.max(0, Math.round(Number(seconds ?? 0)));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

/** Each part's share of the total in whole percent (0 when the total is 0). */
export function share(part: number, total: number): number {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

/** Why a user cannot call now, as the server's reason code, in words. */
export const BLOCKED: Record<string, string> = {
  disabled: "المكالمة مقفولة على باقته",
  kill_switch: "المكالمات كلها واقفة (مفتاح الإيقاف)",
  month_used: "خلّص دقايق الشهر",
  daily_calls: "خلّص مكالمات النهارده",
  daily_cost_cap: "وصل لسقف تكلفة النهارده",
  monthly_cost_cap: "وصل لسقف تكلفة الشهر",
  monthly_tokens: "وصل لسقف توكنز الشهر",
};

/** Why a call ended, as the server records it (`VoiceEndReason` plus the reasons the gateway writes itself). */
export const END_REASON: Record<string, string> = {
  user: "المستخدم قفل",
  time_limit: "خلص وقت المكالمة",
  month_used: "خلّص دقايق الشهر",
  daily_cost_cap: "وصل لسقف التكلفة",
  inactive: "سكوت طويل",
  provider: "خطأ من جوجل",
  network: "النت قطع",
  server: "السيرفر قفلها",
  device_switched: "فتح مكالمة من جهاز تاني",
  kill_switch: "المكالمات اتوقفت",
};

/** A select's options with the saved value added when it is not among them, so a model set elsewhere is not silently replaced. */
export function withCurrent(options: [string, string][], current: string | undefined): [string, string][] {
  const value = (current ?? "").trim();
  return !value || options.some(([id]) => id === value) ? options : [...options, [value, `${value} (مش في القايمة)`]];
}

/** The state of a call's record. */
export const STATUS: Record<string, string> = { live: "شغالة", reconnecting: "بيعيد الاتصال", ended: "خلصت", failed: "فشلت" };
