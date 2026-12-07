/**
 * The ready-made iPhone shortcuts (decision 0061). From iOS 27 a shortcut carries its automation's trigger ("when I
 * receive a message that contains …") and a person adds it from an iCloud link, then turns its automation on. A
 * Message trigger takes one word, so there is one shortcut per word a bank writes; the owner makes each link once on
 * an iPhone with the store build and saves it in the console (`capture_ios_shortcuts`). An empty link means it is not
 * published yet, and the app shows the manual setup instead.
 *
 * The list is the admin's, read through the settings cache; a broken value never breaks the app: it falls back to the
 * words with no links.
 */
import { and, desc, eq, gte, isNotNull } from "drizzle-orm";
import { captureEvents } from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { getSystemSettings } from "../settings-cache";
import type { CaptureOwner } from "./devices";
import { DEFAULT_IOS_SHORTCUTS, ICLOUD_SHORTCUT_LINK, type IosShortcut } from "../../../contracts/capture";

export { DEFAULT_IOS_SHORTCUTS };

/** The admin's list, checked item by item: a bad item is dropped, a bad link becomes "not published". */
export function parseIosShortcuts(raw: string | undefined): IosShortcut[] {
  if (!raw?.trim()) return DEFAULT_IOS_SHORTCUTS;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return DEFAULT_IOS_SHORTCUTS;
  }
  if (!Array.isArray(value)) return DEFAULT_IOS_SHORTCUTS;
  const seen = new Set<string>();
  const list: IosShortcut[] = [];
  for (const item of value.slice(0, 12)) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const word = typeof entry.word === "string" ? entry.word.trim().slice(0, 16) : "";
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    const url = typeof entry.url === "string" && ICLOUD_SHORTCUT_LINK.test(entry.url.trim()) ? entry.url.trim() : null;
    const version = typeof entry.version === "number" && Number.isSafeInteger(entry.version) && entry.version > 0 ? entry.version : 1;
    const sources = Array.isArray(entry.sources) ? entry.sources.filter((slug): slug is string => typeof slug === "string" && /^[a-z0-9_-]{1,64}$/.test(slug)).slice(0, 50) : [];
    list.push({ word, url, version, common: entry.common === true, sources });
  }
  return list.length ? list : DEFAULT_IOS_SHORTCUTS;
}

/**
 * The shortcuts for one person, the ones their banks need first: a word is `suggested` when a bank or wallet the
 * person got messages from in the last 90 days writes it, or, with none known, when most people need it.
 */
export async function iosShortcutsFor(owner: CaptureOwner, now = new Date()) {
  const shortcuts = parseIosShortcuts((await getSystemSettings()).capture_ios_shortcuts);
  const rows = await getDb()
    .selectDistinct({ source: captureEvents.sourceSlug })
    .from(captureEvents)
    .where(and(
      eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType), isNotNull(captureEvents.sourceSlug),
      gte(captureEvents.createdAt, new Date(now.getTime() - 90 * 24 * 3600_000)),
    ))
    .orderBy(desc(captureEvents.sourceSlug))
    .limit(50);
  const mine = new Set(rows.map((row) => row.source!));
  const known = shortcuts.some((shortcut) => shortcut.sources.some((slug) => mine.has(slug)));
  const list = shortcuts.map(({ sources, ...shortcut }) => ({
    ...shortcut,
    suggested: known ? sources.some((slug) => mine.has(slug)) : shortcut.common,
  }));
  return {
    shortcuts: [...list.filter((item) => item.suggested), ...list.filter((item) => !item.suggested)],
    /** At least one word has a published link: the app offers the two-step setup for those. */
    published: list.some((item) => item.url !== null),
  };
}
