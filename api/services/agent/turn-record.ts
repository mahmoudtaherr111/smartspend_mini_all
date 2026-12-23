/**
 * What each message of a conversation has come to, kept in the conversation itself (`metadata.agentTurns`): its key,
 * the stored answer once there is one, and until then what the turn has done so far. A message sent again carries the
 * same key, so it finds its answer, or what was done before the answer was cut off. Written only under the user's turn
 * lock, so one writer at a time.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { chatConversations } from "../../../db/schema";
import { db } from "../../queries/connection";
import type { AgentState, TurnProgress } from "./turn";

export interface TurnRecord {
  key: string;
  /** The person's message as stored: answering it again does not store it again. */
  userMessageId: number;
  /** The stored answer; absent while the turn runs, and after it was cut off. */
  messageId?: number;
  progress?: TurnProgress;
}

export interface TurnOwner {
  id: number;
  type: "oauth" | "local";
}

/** Messages remembered per conversation: a retry comes within minutes, a handful of messages at most. */
const KEPT = 8;

export function turnRecords(metadata: unknown): TurnRecord[] {
  const records = (metadata as { agentTurns?: TurnRecord[] } | null)?.agentTurns;
  return Array.isArray(records) ? records : [];
}

/** The records with this one in place of the earlier one of its key; `null` removes it. */
export function withRecord(records: TurnRecord[], key: string, record: TurnRecord | null): TurnRecord[] {
  const others = records.filter((entry) => entry.key !== key);
  return record ? [...others, record].slice(-KEPT) : others;
}

/** The conversation's metadata with new turn records and, when given, a new agent state. */
export function metadataWith(records: TurnRecord[], state?: AgentState) {
  const base = sql`COALESCE(${chatConversations.metadata}, JSON_OBJECT())`;
  return state
    ? sql`JSON_SET(${base}, '$.agentTurns', CAST(${JSON.stringify(records)} AS JSON), '$.agentState', CAST(${JSON.stringify(state)} AS JSON))`
    : sql`JSON_SET(${base}, '$.agentTurns', CAST(${JSON.stringify(records)} AS JSON))`;
}

export async function keepRecords(user: TurnOwner, conversationId: number, records: TurnRecord[], state?: AgentState): Promise<void> {
  await db
    .update(chatConversations)
    .set({ metadata: metadataWith(records, state) })
    .where(and(eq(chatConversations.id, conversationId), eq(chatConversations.userId, user.id), eq(chatConversations.userType, user.type)));
}

/**
 * Where a message was begun before. A first message is sent again without a conversation, because the app never heard
 * which one it opened: it is looked for in the person's newest conversations.
 */
export async function findTurn(user: TurnOwner, key: string, conversationId?: number): Promise<{ conversationId: number; record: TurnRecord } | null> {
  const mine = and(eq(chatConversations.userId, user.id), eq(chatConversations.userType, user.type));
  const rows = await db
    .select({ id: chatConversations.id, records: sql<unknown>`JSON_EXTRACT(${chatConversations.metadata}, '$.agentTurns')` })
    .from(chatConversations)
    .where(conversationId ? and(mine, eq(chatConversations.id, conversationId)) : mine)
    .orderBy(desc(chatConversations.id))
    .limit(3);
  for (const row of rows) {
    const records = typeof row.records === "string" ? (JSON.parse(row.records) as unknown) : row.records;
    const record = turnRecords({ agentTurns: records }).find((entry) => entry.key === key);
    if (record) return { conversationId: row.id, record };
  }
  return null;
}
