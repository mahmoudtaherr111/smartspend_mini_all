/**
 * Holds a user's memory to its caps (sections.ts), inside the transaction that wrote it. Every writer calls this after
 * it writes: the voice call's facts and summary (slot-store.ts#putMemory, post-call.ts) and the chat's
 * (memory-writer.ts), so a section never stays over its cap until the nightly pass, and a user who talks a lot cannot
 * grow the store faster than it is trimmed. The nightly pass (consolidation.ts) calls it too, for the users nobody
 * has written for.
 *
 * A section over its cap loses its worst rows (`pickEvictions`): their status becomes `expired`, and the pass deletes
 * them after the retention days. Episodes are not evicted but folded into monthly digests (episodes.ts), and a row that
 * is folded or dropped there is deleted at once with its vector: its words live on in the digest, the one thing the
 * user sees and can delete.
 */
import { and, eq, inArray } from "drizzle-orm";
import { aiMemoryEmbeddings, aiMemoryItems } from "../../../db/schema";
import { businessDateKey } from "../../lib/app-time";
import {
  digestContent,
  digestMonth,
  episodeDay,
  joinDigestText,
  planFold,
  type EpisodeRow,
} from "./episodes";
import {
  capOf,
  loadMemoryLimits,
  MEMORY_SECTIONS,
  pickEvictions,
  type MemoryLimits,
  type MemorySection,
} from "./sections";
import type { MemoryOwner, MemoryTransaction } from "./slot-store";
import { contentHash } from "./text-utils";

export interface CapsResult {
  evicted: number;
  folded: number;
  digestsWritten: number;
  digestsDropped: number;
}

export interface CapsOptions {
  limits?: MemoryLimits;
  /** Rows that must stay: what was just written. */
  protect?: number[];
  now?: Date;
  /** Only these sections; all by default. */
  sections?: MemorySection[];
}

const EMPTY: CapsResult = { evicted: 0, folded: 0, digestsWritten: 0, digestsDropped: 0 };

/** Deletes rows and their vectors for good. */
export async function deleteMemoryRows(tx: MemoryTransaction, owner: MemoryOwner, ids: number[]): Promise<void> {
  if (!ids.length) return;
  await tx
    .delete(aiMemoryEmbeddings)
    .where(
      and(
        inArray(aiMemoryEmbeddings.memoryItemId, ids),
        eq(aiMemoryEmbeddings.userId, owner.userId),
        eq(aiMemoryEmbeddings.userType, owner.userType),
      ),
    );
  await tx
    .delete(aiMemoryItems)
    .where(
      and(
        inArray(aiMemoryItems.id, ids),
        eq(aiMemoryItems.userId, owner.userId),
        eq(aiMemoryItems.userType, owner.userType),
      ),
    );
}

export async function enforceMemoryCaps(
  tx: MemoryTransaction,
  owner: MemoryOwner,
  options: CapsOptions = {},
): Promise<CapsResult> {
  const limits = options.limits ?? (await loadMemoryLimits());
  const now = options.now ?? new Date();
  const wanted = new Set<MemorySection>(options.sections ?? MEMORY_SECTIONS);
  const protect = new Set(options.protect ?? []);
  const result: CapsResult = { ...EMPTY };

  const rows = await tx
    .select({
      id: aiMemoryItems.id,
      section: aiMemoryItems.section,
      importance: aiMemoryItems.importance,
      content: aiMemoryItems.content,
      createdAt: aiMemoryItems.createdAt,
      updatedAt: aiMemoryItems.updatedAt,
      lastUsedAt: aiMemoryItems.lastUsedAt,
      metadata: aiMemoryItems.metadata,
    })
    .from(aiMemoryItems)
    .where(
      and(
        eq(aiMemoryItems.userId, owner.userId),
        eq(aiMemoryItems.userType, owner.userType),
        eq(aiMemoryItems.status, "active"),
      ),
    )
    .orderBy(aiMemoryItems.id)
    .limit(5000);

  const evict: number[] = [];
  for (const section of MEMORY_SECTIONS) {
    if (!wanted.has(section)) continue;
    const inSection = rows.filter((row) => row.section === section);
    const cap = capOf(section, limits);
    if (cap === null) continue;
    evict.push(...pickEvictions(section, inSection, cap, now, protect));
  }
  if (evict.length) {
    await tx
      .update(aiMemoryItems)
      .set({ status: "expired" })
      .where(
        and(
          inArray(aiMemoryItems.id, evict),
          eq(aiMemoryItems.userId, owner.userId),
          eq(aiMemoryItems.userType, owner.userType),
        ),
      );
    result.evicted = evict.length;
  }

  if (wanted.has("episode")) {
    const episodes = rows.filter((row) => row.section === "episode");
    const plan = planFold(episodes as EpisodeRow[], limits.episodesDetailed, (date) => businessDateKey(date));
    const digests = episodes.filter((row) => digestMonth(row) !== null);
    // The newest months are the ones kept: a year is as far back as digests reach, so an episode of an older month is
    // not folded into a digest only to be dropped from it.
    const kept = new Set(
      [...new Set([...digests.map((row) => digestMonth(row) as string), ...plan.fold.keys()])]
        .sort()
        .reverse()
        .slice(0, limits.digestsMax),
    );
    const gone: number[] = [];
    for (const [month, lines] of plan.fold) {
      gone.push(...lines.map((row) => row.id));
      if (!kept.has(month)) continue;
      const existing = digests.find((row) => digestMonth(row) === month);
      const previous = existing && typeof existing.metadata === "object" ? (existing.metadata as Record<string, unknown>) : {};
      const text = joinDigestText([...lines.map((row) => row.content), ...(existing ? [existing.content] : [])]);
      const content = digestContent(month, text);
      const metadata = {
        source: "digest",
        kind: "digest",
        month,
        day: episodeDay(lines[0], (date) => businessDateKey(date)),
        count: Number(previous.count ?? 0) + lines.length,
        method: "joined",
        // Joined lines read like a log: the nightly pass asks a model to rewrite them as a few sentences.
        refine: true,
      };
      if (existing) {
        await tx
          .update(aiMemoryItems)
          .set({ content, contentHash: contentHash(content), metadata })
          .where(and(eq(aiMemoryItems.id, existing.id), eq(aiMemoryItems.userId, owner.userId), eq(aiMemoryItems.userType, owner.userType)));
      } else {
        await tx
          .insert(aiMemoryItems)
          .values({
            userId: owner.userId,
            userType: owner.userType,
            memoryType: "summary",
            section: "episode",
            content,
            contentHash: contentHash(content),
            importance: 35,
            status: "active",
            metadata,
          })
          .onDuplicateKeyUpdate({ set: { status: "active", section: "episode", metadata } });
      }
      result.digestsWritten += 1;
    }
    await deleteMemoryRows(tx, owner, gone);
    result.folded = gone.length;
    const dropped = digests.filter((row) => !kept.has(digestMonth(row) as string)).map((row) => row.id);
    await deleteMemoryRows(tx, owner, dropped);
    result.digestsDropped = dropped.length;
  }
  return result;
}
