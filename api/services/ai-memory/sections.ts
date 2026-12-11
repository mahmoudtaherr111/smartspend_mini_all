/**
 * The parts of a user's memory and how big each may grow (decision 0071). Before this, `ai_memory_items` only grew:
 * every call added a summary and up to six facts, the chat up to five items a message, readers looked at a recent
 * window, and an old thing that mattered quietly fell out of it. Now every row belongs to one section, each section
 * has a cap an admin sets, and the thing that leaves a full section is chosen by a rule that can be tested.
 *
 *   profile   what is true about the person and has no home elsewhere in the app (a slot from ./slots.ts; one value each)
 *   thread    agreements, plans and follow-ups: things still open, most with an end date
 *   boundary  how they like to be spoken to, and offers they declined
 *   episode   what each call was about; the newest few whole, older ones folded into one digest per month
 *   note      "remember that..." with no slot; the one nobody uses leaves first
 *
 * Pure functions here; the stores that apply them are slot-store.ts (every write) and consolidation.ts (every night).
 */
import { getSystemSettings } from "../../lib/settings-cache";
import { readSlot, slotMeta, type SlotKind } from "./slots";

export const MEMORY_SECTIONS = ["profile", "thread", "boundary", "episode", "note"] as const;
export type MemorySection = (typeof MEMORY_SECTIONS)[number];

const BY_SLOT_KIND: Record<SlotKind, MemorySection> = {
  profile: "profile",
  life: "profile",
  preference: "boundary",
  refusal: "boundary",
  goal: "thread",
  followup: "thread",
};

/**
 * The section of a memory: its slot decides when it has one, else its type; something the user asked outright to remember,
 * with no slot, is a note. The same rule is written in SQL in
 * db/migrations/0060_memory_sections.sql for the rows that existed; tests/memory-sections.test.ts holds them together.
 */
export function sectionOf(type: string, slot: string | null | undefined, explicit = false): MemorySection {
  const known = readSlot(slot ?? undefined);
  if (known) return BY_SLOT_KIND[known.kind];
  if (type === "summary") return "episode";
  if (type === "followup" || type === "refusal") return type === "followup" ? "thread" : "boundary";
  // "Remember that..." with no slot is a note, whatever type the call filed it under.
  if (explicit) return "note";
  if (type === "plan" || type === "agreement") return "thread";
  if (type === "preference") return "boundary";
  return "note";
}

/** Everything that decides how many a user keeps, from the admin's settings (api/lib/system-settings-registry.ts). */
export interface MemoryLimits {
  profile: number;
  thread: number;
  boundary: number;
  note: number;
  /** Call summaries kept whole before older ones fold into a monthly digest. */
  episodesDetailed: number;
  /** Monthly digests kept; the oldest beyond it is dropped. */
  digestsMax: number;
  /** The characters the call's opening memory brief may use. */
  briefChars: number;
  inactiveRetentionDays: number;
}

export const DEFAULT_MEMORY_LIMITS: MemoryLimits = {
  profile: 20,
  thread: 10,
  boundary: 10,
  note: 20,
  episodesDetailed: 5,
  digestsMax: 12,
  briefChars: 1600,
  inactiveRetentionDays: 30,
};

function whole(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  if (value === undefined || value === "" || !Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}

/** The limits in settings, each held to a sensible range so a typo cannot empty a user's memory or let it grow without end. */
export function memoryLimitsFrom(settings: Record<string, string>): MemoryLimits {
  const d = DEFAULT_MEMORY_LIMITS;
  return {
    profile: whole(settings.memory_cap_profile, d.profile, 1, 100),
    thread: whole(settings.memory_cap_threads, d.thread, 1, 50),
    boundary: whole(settings.memory_cap_boundaries, d.boundary, 1, 50),
    note: whole(settings.memory_cap_notes, d.note, 1, 100),
    episodesDetailed: whole(settings.memory_episodes_detailed, d.episodesDetailed, 1, 20),
    digestsMax: whole(settings.memory_episode_digests_max, d.digestsMax, 1, 36),
    briefChars: whole(settings.memory_brief_chars, d.briefChars, 400, 6000),
    inactiveRetentionDays: whole(settings.memory_inactive_retention_days, d.inactiveRetentionDays, 1, 365),
  };
}

export async function loadMemoryLimits(): Promise<MemoryLimits> {
  return memoryLimitsFrom(await getSystemSettings().catch(() => ({})));
}

/** The cap of a section that has one; episodes are folded rather than evicted, so they have none here. */
export function capOf(section: MemorySection, limits: MemoryLimits): number | null {
  switch (section) {
    case "profile":
      return limits.profile;
    case "thread":
      return limits.thread;
    case "boundary":
      return limits.boundary;
    case "note":
      return limits.note;
    case "episode":
      return null;
  }
}

/** What a row needs to be ranked: the columns, nothing of what it says. */
export interface RankableMemory {
  id: number;
  importance: number;
  createdAt: Date | null;
  updatedAt: Date | null;
  lastUsedAt: Date | null;
  metadata: unknown;
}

const DAY_MS = 86_400_000;

function atOrZero(date: Date | null | undefined): number {
  return date ? date.getTime() : 0;
}

/**
 * How much a memory deserves its place: its importance, a bonus when the user said it outright, a bonus when a call
 * or a search used it in the last two months, and a slow decay with the time since it was said or used.
 */
export function keepScore(row: RankableMemory, now: Date): number {
  const meta = row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
  const said = Math.max(atOrZero(row.updatedAt), atOrZero(row.createdAt));
  const touched = Math.max(said, atOrZero(row.lastUsedAt));
  const ageDays = Math.max(0, (now.getTime() - touched) / DAY_MS);
  const used = row.lastUsedAt && now.getTime() - row.lastUsedAt.getTime() < 60 * DAY_MS ? 10 : 0;
  return (row.importance || 0) + (meta.explicit === true ? 15 : 0) + used - Math.min(30, ageDays / 10);
}

/**
 * The ids that must leave a section that holds more than its cap, worst first. `protect` are never chosen (the row just
 * written: what the user said now is the newest explicit statement, however low its importance). Notes go by use:
 * one never used leaves first, then the one used longest ago; the other sections go by `keepScore`.
 */
export function pickEvictions(
  section: MemorySection,
  rows: RankableMemory[],
  cap: number,
  now: Date,
  protect: ReadonlySet<number> = new Set(),
): number[] {
  const overflow = rows.length - Math.max(0, cap);
  if (overflow <= 0) return [];
  const order =
    section === "note"
      ? (a: RankableMemory, b: RankableMemory) =>
          // Never used leaves before used, whatever the times (stored to the second, they tie within one second).
          Number(Boolean(a.lastUsedAt)) - Number(Boolean(b.lastUsedAt)) ||
          lastTouch(a) - lastTouch(b) || a.importance - b.importance || a.id - b.id
      : (a: RankableMemory, b: RankableMemory) => keepScore(a, now) - keepScore(b, now) || a.id - b.id;
  return rows
    .filter((row) => !protect.has(row.id))
    .sort(order)
    .slice(0, overflow)
    .map((row) => row.id);
}

function lastTouch(row: RankableMemory): number {
  return Math.max(atOrZero(row.lastUsedAt), atOrZero(row.createdAt));
}

/** Whether a memory's own end date has passed. */
export function isPastEnd(validUntil: Date | null, metadata: unknown, now: Date): boolean {
  const until = validUntil ?? slotMeta(metadata).validUntil;
  return Boolean(until && until.getTime() < now.getTime());
}
