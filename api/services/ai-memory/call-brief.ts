/**
 * What the live call knows from memory, and how it asks for more.
 *
 *  - `buildCallMemoryBrief`: the compact text a call opens with. It is billed again on every turn, so it has a character
 *    budget (an admin setting, 1,600 by default) and is chosen, not listed: what is open or due first, then what the
 *    person asked not to be pushed on, then what they told us, then the line of the last call. Payday and income are the
 *    profile's (the call's snapshot already carries them), so they are never repeated here.
 *  - `recallMemory`: one question into the same memory, for the call's `memory` tool, through the retriever the chat uses.
 *
 * Both mark what they used (`last_used_at`), which is what keeps a used note from being the one a full section pushes out.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { aiMemoryItems } from "../../../db/schema";
import { businessDateKey } from "../../lib/app-time";
import { createLogger } from "../../lib/log";
import { db } from "../../queries/connection";
import { digestMonth } from "./episodes";
import { retrieveMemoryContext } from "./memory-retriever";
import { PROFILE_ROUTES } from "./profile-route";
import { loadMemoryLimits, type MemorySection } from "./sections";
import { slotMeta } from "./slots";

const log = createLogger("memory-brief");

export interface MemoryIdentity {
  userId: number;
  userType: string;
}

export type BriefGroup = "profile" | "thread" | "preference" | "refusal" | "episode";

export interface BriefItem {
  id: number;
  group: BriefGroup;
  section: MemorySection;
  /** The line as the call reads it, with the day it was said when known. */
  text: string;
  /** How relevant it is now: higher is chosen first. */
  rank: number;
}

export interface CallMemoryBrief {
  /** The brief as one text, or "" when nothing is worth saying. */
  text: string;
  /** The same, line by line, headers included (what the call's snapshot appends). */
  lines: string[];
  items: BriefItem[];
  chars: number;
}

/** A memory row as the brief reads it: the columns, with `validUntil` from the column or the slot's metadata. */
export interface BriefRow {
  id: number;
  type: string;
  section: string;
  content: string;
  importance: number;
  createdAt: Date | null;
  updatedAt: Date | null;
  lastUsedAt?: Date | null;
  validUntil?: Date | null;
  metadata: unknown;
}

const HEADERS: Record<BriefGroup, string> = {
  profile: "اللي قاله قبل كده (ممكن يكون اتغير، اتأكد قبل ما تبني عليه قرار):",
  thread: "مفتوح من قبل كده (افتحه لو جه في سياقه):",
  preference: "بيحب الكلام كده (التزم بيه):",
  refusal: "رفض قبل كده (متقترحهوش تاني إلا لو هو فتح الموضوع):",
  episode: "آخر مكالمة:",
};

/** The order the lines are written in. */
const RENDER_ORDER: BriefGroup[] = ["profile", "thread", "preference", "refusal", "episode"];

/** At most this many of a group, however much budget is left. */
const GROUP_LIMIT: Record<BriefGroup, number> = { profile: 6, thread: 3, preference: 3, refusal: 3, episode: 1 };

const DAY_MS = 86_400_000;
const LINE_MAX = 140;

function metaOf(row: BriefRow): Record<string, unknown> {
  return row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
}

function groupOf(row: BriefRow): BriefGroup | null {
  const meta = metaOf(row);
  // A payday or income memory that disagrees with the profile is reported, not said (consolidation.ts).
  if (meta.profileConflict === true) return null;
  const slot = slotMeta(row.metadata).slot;
  if (slot && PROFILE_ROUTES[slot]) return null;
  switch (row.section) {
    case "profile":
      return "profile";
    case "thread":
      return "thread";
    case "boundary":
      return row.type === "refusal" || (slot ?? "").startsWith("refusal:") ? "refusal" : "preference";
    case "episode":
      return "episode";
    default:
      return null;
  }
}

function endOf(row: BriefRow): Date | null {
  return row.validUntil ?? slotMeta(row.metadata).validUntil;
}

/** How relevant a memory is now: its importance, how recently it was said, and for an open thread how near its end is. */
export function relevance(row: BriefRow, group: BriefGroup, now: Date): number {
  const said = Math.max(row.updatedAt?.getTime() ?? 0, row.createdAt?.getTime() ?? 0);
  const ageDays = Math.max(0, (now.getTime() - said) / DAY_MS);
  let rank = (row.importance || 0) + Math.max(0, 30 - ageDays / 3);
  const end = endOf(row);
  if (group === "thread" && end) {
    const daysLeft = (end.getTime() - now.getTime()) / DAY_MS;
    if (daysLeft <= 7) rank += 60 - Math.max(0, daysLeft) * 4;
  }
  return rank;
}

function priorityOf(row: BriefRow, group: BriefGroup, now: Date): number {
  if (group === "thread") {
    const end = endOf(row);
    return end && (end.getTime() - now.getTime()) / DAY_MS <= 7 ? 0 : 2;
  }
  return group === "refusal" || group === "preference" ? 1 : group === "profile" ? 3 : 4;
}

function line(row: BriefRow, group: BriefGroup, dayOf: (date: Date) => string): string {
  const limit = group === "episode" ? 200 : LINE_MAX;
  const text = String(row.content).replace(/\s+/g, " ").trim().slice(0, limit);
  if (group === "episode" || group === "refusal") {
    // An episode already says its day ("مكالمة 23/9: ...") or its month; a refusal's day is not what matters.
    return text;
  }
  const meta = slotMeta(row.metadata);
  const day = meta.day ?? (row.updatedAt ? dayOf(row.updatedAt) : null);
  const [, month, date] = day ? day.split("-") : [];
  return day ? `${text} (${Number(date)}/${Number(month)})` : text;
}

/**
 * Chooses what fits the budget, without a database: pure over the rows. Open or due threads first, then boundaries,
 * then other threads, then what the person told us, then the last call; a line that does not fit is skipped and the next
 * smaller one tried. A header costs its length the first time its group is used.
 */
export function selectBrief(
  rows: BriefRow[],
  budgetChars: number,
  now = new Date(),
  dayOf: (date: Date) => string = (date) => businessDateKey(date),
): CallMemoryBrief {
  const candidates = rows
    .filter((row) => {
      const end = endOf(row);
      return !end || end.getTime() >= now.getTime();
    })
    .flatMap((row) => {
      const group = groupOf(row);
      return group ? [{ row, group, priority: priorityOf(row, group, now), rank: relevance(row, group, now) }] : [];
    });
  // The newest episode only: a digest is older history, said only when there is no whole episode.
  const wholeEpisodes = candidates.filter((item) => item.group === "episode" && digestMonth(item.row) === null);
  const episodes = candidates.filter((item) => item.group === "episode");
  const newest = (wholeEpisodes.length ? wholeEpisodes : episodes).sort(
    (a, b) => (b.row.createdAt?.getTime() ?? 0) - (a.row.createdAt?.getTime() ?? 0) || b.row.id - a.row.id,
  )[0];
  const pool = candidates.filter((item) => item.group !== "episode").concat(newest ? [newest] : []);
  pool.sort((a, b) => a.priority - b.priority || b.rank - a.rank || a.row.id - b.row.id);

  const taken = new Map<BriefGroup, Array<{ id: number; text: string; rank: number; section: MemorySection }>>();
  let used = 0;
  for (const item of pool) {
    const list = taken.get(item.group) ?? [];
    if (list.length >= GROUP_LIMIT[item.group]) continue;
    const text = line(item.row, item.group, dayOf);
    const cost = (item.group === "episode" ? 0 : 2) + text.length + (list.length ? 0 : HEADERS[item.group].length) + 1;
    if (used + cost > budgetChars) continue;
    used += cost;
    list.push({ id: item.row.id, text, rank: item.rank, section: item.row.section as MemorySection });
    taken.set(item.group, list);
  }

  const lines: string[] = [];
  const items: BriefItem[] = [];
  for (const group of RENDER_ORDER) {
    const list = taken.get(group);
    if (!list?.length) continue;
    if (group === "episode") {
      lines.push(`${HEADERS.episode} ${list[0].text}`);
    } else {
      lines.push(HEADERS[group], ...list.map((entry) => `- ${entry.text}`));
    }
    items.push(...list.map((entry) => ({ id: entry.id, group, section: entry.section, text: entry.text, rank: entry.rank })));
  }
  const text = lines.join("\n");
  return { text, lines, items, chars: text.length };
}

/** Marks memories as used now, without touching the day they were last said (`updated_at` stays). */
export async function markMemoryUsed(owner: MemoryIdentity, ids: number[], now = new Date()): Promise<void> {
  const unique = [...new Set(ids.filter((id) => Number.isInteger(id)))];
  if (!unique.length) return;
  await db
    .update(aiMemoryItems)
    .set({ lastUsedAt: now, updatedAt: sql`${aiMemoryItems.updatedAt}` })
    .where(
      and(
        inArray(aiMemoryItems.id, unique),
        eq(aiMemoryItems.userId, owner.userId),
        eq(aiMemoryItems.userType, owner.userType),
        eq(aiMemoryItems.status, "active"),
      ),
    );
}

/**
 * The brief a call opens with: the user's memory, chosen to fit `budgetChars` (the admin's `memory_brief_chars` unless
 * given). Reads at most a hundred rows, newest first, of the sections the brief draws from.
 */
export async function buildCallMemoryBrief(
  identity: MemoryIdentity,
  options: { budgetChars?: number; now?: Date; touch?: boolean } = {},
): Promise<CallMemoryBrief> {
  const now = options.now ?? new Date();
  const budget = options.budgetChars ?? (await loadMemoryLimits()).briefChars;
  const rows = await db
    .select({
      id: aiMemoryItems.id,
      type: aiMemoryItems.memoryType,
      section: aiMemoryItems.section,
      content: aiMemoryItems.content,
      importance: aiMemoryItems.importance,
      createdAt: aiMemoryItems.createdAt,
      updatedAt: aiMemoryItems.updatedAt,
      lastUsedAt: aiMemoryItems.lastUsedAt,
      validUntil: aiMemoryItems.validUntil,
      metadata: aiMemoryItems.metadata,
    })
    .from(aiMemoryItems)
    .where(
      and(
        eq(aiMemoryItems.userId, identity.userId),
        eq(aiMemoryItems.userType, identity.userType),
        eq(aiMemoryItems.status, "active"),
        inArray(aiMemoryItems.section, ["profile", "thread", "boundary", "episode"]),
      ),
    )
    .orderBy(desc(aiMemoryItems.updatedAt))
    .limit(100);
  const brief = selectBrief(rows, budget, now);
  if (options.touch !== false && brief.items.length) {
    void markMemoryUsed(identity, brief.items.map((item) => item.id), now).catch((error: unknown) =>
      log.warn({ event: "memory.brief_touch_failed", err: error }, "Memory use not marked"),
    );
  }
  return brief;
}

export interface RecalledMemory {
  /** The memory's id when it is a row of the user's memory (a chat summary has none); `forget` takes it. */
  memoryId: number | null;
  section: MemorySection | null;
  text: string;
  /** The Cairo day it was written. */
  date: string | null;
  score: number;
}

/**
 * Memory for one question, asked in the call: the retriever the chat uses (words and, when enabled, meaning), at most
 * `limit` results, each with the section it belongs to. What it returns is marked used.
 */
export async function recallMemory(identity: MemoryIdentity, query: string, limit = 4): Promise<RecalledMemory[]> {
  const result = await retrieveMemoryContext({ userId: identity.userId, userType: identity.userType, query, limit });
  const found = [...result.memories, ...result.capsules, ...result.actions]
    .sort((a, b) => b.score - a.score)
    .slice(0, Math.min(Math.max(limit, 1), 12));
  const ids = found.filter((item) => item.source === "memory").map((item) => Number(item.id)).filter(Number.isInteger);
  const sections = new Map<number, MemorySection>();
  if (ids.length) {
    const rows = await db
      .select({ id: aiMemoryItems.id, section: aiMemoryItems.section })
      .from(aiMemoryItems)
      .where(
        and(
          inArray(aiMemoryItems.id, ids),
          eq(aiMemoryItems.userId, identity.userId),
          eq(aiMemoryItems.userType, identity.userType),
        ),
      );
    for (const row of rows) sections.set(row.id, row.section as MemorySection);
    void markMemoryUsed(identity, ids).catch((error: unknown) =>
      log.warn({ event: "memory.recall_touch_failed", err: error }, "Memory use not marked"),
    );
  }
  return found.map((item) => {
    const memoryId = item.source === "memory" ? Number(item.id) : null;
    return {
      memoryId,
      section: memoryId !== null ? (sections.get(memoryId) ?? null) : null,
      text: String(item.content).replace(/\s+/g, " ").slice(0, 160),
      date: item.createdAt ? businessDateKey(new Date(item.createdAt)) : null,
      score: item.score,
    };
  });
}
