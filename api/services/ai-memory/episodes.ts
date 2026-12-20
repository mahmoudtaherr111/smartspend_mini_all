/**
 * Episodes are what each call was about. The newest few stay whole; an older one is folded into the digest of its Cairo
 * month, so a year of calls is at most twelve short digests instead of hundreds of rows that crowd every reader's
 * recent window. Folding is deterministic (the lines of the month are joined, newest first, and cut at a length); a
 * text model later rewrites a joined digest into a few clean sentences (consolidation.ts), but nothing waits for it.
 *
 * Pure planning here; applying a plan to the tables is `foldEpisodes` in caps.ts.
 */
import { slotMeta } from "./slots";

export interface EpisodeRow {
  id: number;
  content: string;
  createdAt: Date | null;
  metadata: unknown;
}

const MONTHS = ["يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر"];

/** Characters a joined digest may hold before the oldest lines are cut. */
export const DIGEST_MAX_CHARS = 700;

function meta(row: { metadata: unknown }): Record<string, unknown> {
  return row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
}

export function isDigest(row: { metadata: unknown }): boolean {
  return meta(row).kind === "digest";
}

/** The Cairo day an episode is about: when it was said (`metadata.day`), else when it was written. */
export function episodeDay(row: EpisodeRow, dayOf: (date: Date) => string): string {
  return slotMeta(row.metadata).day ?? (row.createdAt ? dayOf(row.createdAt) : "0000-00-00");
}

export function monthOfDay(day: string): string {
  return day.slice(0, 7);
}

export function monthLabel(month: string): string {
  const [year, number] = month.split("-");
  return `${MONTHS[Number(number) - 1] ?? number} ${year}`;
}

const DIGEST_PREFIX = "خلاصة مكالمات ";

/** The text of a digest of a month. */
export function digestContent(month: string, text: string): string {
  return `${DIGEST_PREFIX}${monthLabel(month)}: ${text}`;
}

/** What a stored line says without the label in front of it ("مكالمة 23/9: ...", "مكالمة مع لوجي 23/9: ..." or "خلاصة مكالمات ...: ..."). */
export function bareText(content: string): string {
  return content.replace(/\s+/g, " ").replace(/^(?:مكالمة(?:\s+مع\s+\S+)?\s+\d{1,2}\/\d{1,2}|خلاصة مكالمات\s+[^:]{3,30})\s*:\s*/, "").trim();
}

/** The lines of a month, newest first, cut where the digest is full: the newest are the ones that still matter. */
export function joinDigestText(lines: string[], maxChars = DIGEST_MAX_CHARS): string {
  const parts: string[] = [];
  let used = 0;
  for (const line of lines.map(bareText).filter(Boolean)) {
    const next = used + line.length + (parts.length ? 3 : 0);
    if (next > maxChars) {
      if (!parts.length) parts.push(line.slice(0, maxChars));
      break;
    }
    parts.push(line);
    used = next;
  }
  return parts.join(" | ");
}

export interface FoldPlan {
  /** Whole episodes that stay as they are. */
  keep: EpisodeRow[];
  /** Whole episodes to fold, by month, each month's newest first. */
  fold: Map<string, EpisodeRow[]>;
}

/**
 * Which whole episodes stay and which fold: the newest `detailed` stay (by the day they were said, then by id), the rest
 * go to the digest of their month. Digests are not episodes here: they are not counted and not folded again.
 */
export function planFold(episodes: EpisodeRow[], detailed: number, dayOf: (date: Date) => string): FoldPlan {
  const whole = episodes
    .filter((row) => !isDigest(row))
    .map((row) => ({ row, day: episodeDay(row, dayOf) }))
    .sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : b.row.id - a.row.id));
  const fold = new Map<string, EpisodeRow[]>();
  for (const { row, day } of whole.slice(Math.max(0, detailed))) {
    const month = monthOfDay(day);
    fold.set(month, [...(fold.get(month) ?? []), row]);
  }
  return { keep: whole.slice(0, Math.max(0, detailed)).map((item) => item.row), fold };
}

/** The months of digests that are past the cap: the oldest, so a year of calls is the most that is remembered. */
export function digestsToDrop(digests: Array<{ id: number; month: string }>, max: number): number[] {
  return [...digests]
    .sort((a, b) => (a.month < b.month ? 1 : a.month > b.month ? -1 : b.id - a.id))
    .slice(Math.max(0, max))
    .map((digest) => digest.id);
}

/** The month a digest row stands for, or null for a row that is not one. */
export function digestMonth(row: { metadata: unknown }): string | null {
  const month = meta(row).month;
  return isDigest(row) && typeof month === "string" && /^\d{4}-\d{2}$/.test(month) ? month : null;
}
