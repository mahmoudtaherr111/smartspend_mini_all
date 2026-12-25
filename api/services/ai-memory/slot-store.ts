/** Atomic memory writes, serialized by the account row across workers and server replicas. */
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  aiConversationSummaries,
  aiMemoryItems,
  chatConversations,
  chatMessages,
  localUsers,
  users,
} from "../../../db/schema";
import { db } from "../../queries/connection";
import { enforceMemoryCaps } from "./caps";
import { profileRouteOf, routeStatement } from "./profile-route";
import { sectionOf } from "./sections";
import { readSlot, slotMeta } from "./slots";
import { contentHash } from "./text-utils";

export type MemoryTransaction = Parameters<
  Parameters<typeof db.transaction>[0]
>[0];
export interface MemoryOwner {
  userId: number;
  userType: string;
}

export async function withMemoryOwnerLock<T>(
  owner: MemoryOwner,
  work: (tx: MemoryTransaction) => Promise<T>,
): Promise<T> {
  if (owner.userType !== "oauth" && owner.userType !== "local")
    throw new Error("memory_user_type");
  return db.transaction(async (tx) => {
    const table = owner.userType === "oauth" ? users : localUsers;
    const [account] = await tx
      .select({ id: table.id })
      .from(table)
      .where(eq(table.id, owner.userId))
      .for("update");
    // A delayed summary must not recreate data for an account that has been deleted.
    if (!account) throw new Error("memory_user_missing");
    return work(tx);
  });
}

/** Retain only a processed-message watermark: old conversations cannot teach a forgotten fact again next turn. */
export async function forgetConversationSummaries(
  tx: MemoryTransaction,
  owner: MemoryOwner,
): Promise<void> {
  // Read first, from this person's conversations only and without a lock: an UPDATE that reads `chat_messages` itself
  // locks every row it passes, and other people's messages wait behind it.
  const conversations = await tx
    .select({
      id: chatConversations.id,
      count: sql<number>`COUNT(${chatMessages.id})`,
      lastId: sql<number>`COALESCE(MAX(${chatMessages.id}), 0)`,
    })
    .from(chatConversations)
    .leftJoin(
      chatMessages,
      eq(chatMessages.conversationId, chatConversations.id),
    )
    .where(
      and(
        eq(chatConversations.userId, owner.userId),
        eq(chatConversations.userType, owner.userType),
      ),
    )
    .groupBy(chatConversations.id);
  for (let i = 0; i < conversations.length; i += 200) {
    const part = conversations.slice(i, i + 200);
    const lastIds = sql.join(part.map((row) => sql`WHEN ${row.id} THEN ${Number(row.lastId)}`), sql` `);
    await tx
      .update(chatConversations)
      .set({
        metadata: sql`JSON_SET(COALESCE(${chatConversations.metadata}, JSON_OBJECT()), '$.memoryProcessedId', CASE ${chatConversations.id} ${lastIds} END)`,
      })
      .where(
        and(
          inArray(chatConversations.id, part.map((row) => row.id)),
          eq(chatConversations.userId, owner.userId),
          eq(chatConversations.userType, owner.userType),
        ),
      );
    await tx
      .insert(aiConversationSummaries)
      .values(
        part.map((row) => ({
          ...owner,
          conversationId: row.id,
          capsule: "",
          runningSummary: "",
          messageCount: Number(row.count),
          source: "chat",
        })),
      )
      .onDuplicateKeyUpdate({
        set: {
          capsule: "",
          runningSummary: "",
          messageCount: sql`VALUES(message_count)`,
        },
      });
  }
}

export function observedMemoryTime(metadata: unknown): number {
  const meta =
    metadata && typeof metadata === "object"
      ? (metadata as Record<string, unknown>)
      : {};
  const precise =
    typeof meta.observedAt === "string" ? Date.parse(meta.observedAt) : NaN;
  if (Number.isFinite(precise)) return precise;
  const day = slotMeta(metadata).day;
  return day ? Date.parse(`${day}T00:00:00Z`) : 0;
}


function validUntilOf(raw: Record<string, unknown>): Date | null {
  return slotMeta({ validUntil: raw.validUntil }).validUntil;
}

/**
 * Writes one memory and holds the user's memory to its caps (caps.ts). Returns false for an older delayed write, or
 * for a statement the profile already answers with a newer value. Replacement and insertion either both commit or
 * neither does.
 *
 * Where the memory goes is decided here, so every writer gets the same rules: its section follows its slot and type
 * (sections.ts); a payday or income statement is written to the profile and not kept as a memory (profile-route.ts); what
 * was just written is never the one a full section pushes out.
 */
export async function putMemory(
  tx: MemoryTransaction,
  owner: MemoryOwner,
  record: typeof aiMemoryItems.$inferInsert,
  observedAt: Date,
  replaces?: number | null,
): Promise<boolean> {
  const raw =
    record.metadata && typeof record.metadata === "object"
      ? (record.metadata as Record<string, unknown>)
      : {};
  const slot = readSlot(raw.slot)?.slot;
  const scope = and(
    eq(aiMemoryItems.userId, owner.userId),
    eq(aiMemoryItems.userType, owner.userType),
  );
  const inSlot = slot
    ? and(
        scope,
        eq(aiMemoryItems.status, "active"),
        sql`JSON_UNQUOTE(JSON_EXTRACT(${aiMemoryItems.metadata}, '$.slot')) = ${slot}`,
      )
    : undefined;
  if (slot && profileRouteOf(slot)) {
    const outcome = await routeStatement(owner, slot, String(record.content), observedAt);
    if (outcome !== "kept") {
      // The profile has it now: an older memory of the same thing is retired, and nothing is kept beside the profile.
      if (inSlot) await tx.update(aiMemoryItems).set({ status: "replaced" }).where(inSlot);
      if (replaces)
        await tx
          .update(aiMemoryItems)
          .set({ status: "replaced" })
          .where(and(scope, eq(aiMemoryItems.id, replaces)));
      return outcome === "routed";
    }
  }
  if (inSlot) {
    const current = await tx
      .select({ metadata: aiMemoryItems.metadata })
      .from(aiMemoryItems)
      .where(inSlot)
      .for("update");
    if (
      current.some(
        (row) => observedMemoryTime(row.metadata) > observedAt.getTime(),
      )
    )
      return false;
    await tx.update(aiMemoryItems).set({ status: "replaced" }).where(inSlot);
  }
  if (replaces)
    await tx
      .update(aiMemoryItems)
      .set({ status: "replaced" })
      .where(and(scope, eq(aiMemoryItems.id, replaces)));
  const metadata = { ...raw, observedAt: observedAt.toISOString() };
  const section = sectionOf(String(record.memoryType ?? "fact"), slot, raw.explicit === true);
  const validUntil = validUntilOf(raw);
  await tx
    .insert(aiMemoryItems)
    .values({
      ...record,
      userId: owner.userId,
      userType: owner.userType,
      status: "active",
      section,
      validUntil,
      metadata,
    })
    .onDuplicateKeyUpdate({
      set: {
        status: "active",
        memoryType: record.memoryType,
        importance: record.importance,
        section,
        validUntil,
        metadata,
        updatedAt: new Date(),
      },
    });
  const [stored] = await tx
    .select({ id: aiMemoryItems.id })
    .from(aiMemoryItems)
    .where(and(scope, eq(aiMemoryItems.contentHash, record.contentHash)))
    .limit(1);
  await enforceMemoryCaps(tx, owner, { protect: stored ? [stored.id] : [] });
  return true;
}

/**
 * The summary of a call: one episode. The same text twice is the same call written twice and changes nothing. Older
 * episodes fold into monthly digests (caps.ts) when the writer holds the caps afterwards.
 */
export async function putEpisode(
  tx: MemoryTransaction,
  owner: MemoryOwner,
  episode: { content: string; metadata: Record<string, unknown>; importance?: number },
): Promise<void> {
  await tx
    .insert(aiMemoryItems)
    .values({
      userId: owner.userId,
      userType: owner.userType,
      memoryType: "summary",
      section: "episode",
      content: episode.content,
      contentHash: contentHash(episode.content),
      importance: episode.importance ?? 40,
      status: "active",
      metadata: episode.metadata,
    })
    .onDuplicateKeyUpdate({
      set: { status: "active", section: "episode", updatedAt: new Date() },
    });
}
