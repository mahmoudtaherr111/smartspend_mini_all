/**
 * One-time cleanup of chat memories the word-rule writer kept by mistake before 2026-12-17: the user's own questions and
 * requests («عايز اشتري ايفون ب 55 الف، اقدر امتى؟», «خلاص اعملي خطة احوش للموبايل») kept as facts and plans, and
 * sentences kept as a dislike only because they said «بكره» (tomorrow). The writer no longer keeps either
 * (`isQuestionOrRequest` in api/services/ai-memory/memory-writer.ts). Call summaries, slotted facts and anything the
 * user asked to remember are left alone. Each row goes with its vector, under the owner's memory lock, as «forget» does.
 *
 * Usage:
 *   npx tsx scripts/ops/purge-question-memories.ts           # lists counts per kind, changes nothing
 *   npx tsx scripts/ops/purge-question-memories.ts --apply   # deletes them
 */
import "dotenv/config";
import { and, eq, inArray } from "drizzle-orm";
import { aiMemoryEmbeddings, aiMemoryItems } from "../../db/schema";
import { invalidateMemoryUserCache } from "../../api/services/ai-memory/memory-retriever";
import { isQuestionOrRequest } from "../../api/services/ai-memory/memory-writer";
import { withMemoryOwnerLock } from "../../api/services/ai-memory/slot-store";
import { normalizeMemoryText } from "../../api/services/ai-memory/text-utils";
import { db } from "../../api/queries/connection";

type Row = { id: number; userId: number; userType: "oauth" | "local"; memoryType: string; content: string; metadata: unknown };

/** Why a row is a mistake, or null to keep it. Only rows the chat's word rules wrote are considered. */
function mistake(row: Row): "question" | "tomorrow" | null {
  const meta = (row.metadata ?? {}) as { extractedBy?: string; reason?: string; slot?: string };
  if (meta.extractedBy !== "deterministic_v2" || meta.slot) return null;
  if (meta.reason === "assistant_plan_confirmed_by_user") return null;
  if (isQuestionOrRequest(row.content)) return "question";
  const normalized = normalizeMemoryText(row.content);
  if (row.memoryType === "preference" && normalized.includes("بكره") && !/بحب|افضل|مفضل|مش بحب/.test(normalized)) return "tomorrow";
  return null;
}

async function main() {
  const apply = process.argv.includes("--apply");
  const rows = (await db
    .select({
      id: aiMemoryItems.id,
      userId: aiMemoryItems.userId,
      userType: aiMemoryItems.userType,
      memoryType: aiMemoryItems.memoryType,
      content: aiMemoryItems.content,
      metadata: aiMemoryItems.metadata,
    })
    .from(aiMemoryItems)
    .where(eq(aiMemoryItems.status, "active"))) as Row[];

  const byOwner = new Map<string, { owner: { userId: number; userType: "oauth" | "local" }; ids: number[] }>();
  const counts = { question: 0, tomorrow: 0 };
  for (const row of rows) {
    const why = mistake(row);
    if (!why) continue;
    counts[why] += 1;
    const key = `${row.userType}:${row.userId}`;
    const entry = byOwner.get(key) ?? { owner: { userId: row.userId, userType: row.userType }, ids: [] };
    entry.ids.push(row.id);
    byOwner.set(key, entry);
  }
  // Counts and ids only: memory text is never printed (golden rule 10).
  console.log(`active memories: ${rows.length}; questions/requests: ${counts.question}; «بكره» as a dislike: ${counts.tomorrow}; owners: ${byOwner.size}`);
  for (const { owner, ids } of byOwner.values()) console.log(`  ${owner.userType}:${owner.userId} -> ${ids.join(", ")}`);
  if (!apply) {
    console.log("dry run: nothing deleted (add --apply)");
    return;
  }
  for (const { owner, ids } of byOwner.values()) {
    await withMemoryOwnerLock(owner, async (tx) => {
      const mine = and(eq(aiMemoryItems.userId, owner.userId), eq(aiMemoryItems.userType, owner.userType));
      await tx.delete(aiMemoryItems).where(and(mine, inArray(aiMemoryItems.id, ids)));
      await tx
        .delete(aiMemoryEmbeddings)
        .where(
          and(
            eq(aiMemoryEmbeddings.userId, owner.userId),
            eq(aiMemoryEmbeddings.userType, owner.userType),
            inArray(aiMemoryEmbeddings.memoryItemId, ids),
          ),
        );
    });
    await invalidateMemoryUserCache(owner.userId, owner.userType);
  }
  console.log(`deleted ${counts.question + counts.tomorrow} memories`);
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
