/**
 * Chat Router — tRPC endpoints for the AI Assistant (decision 0077).
 *
 * All chat messages run through the unified agent (`api/services/agent/channels/chat.ts#runChatTurn`),
 * sharing tools, NumberGuard, DraftBook, memory, and per-plan limits/budget with WhatsApp and voice calls.
 * Historical `confirmAction`/`cancelAction` and `structuredFromToolResults` remain so older stored rows
 * and legacy clients continue to work without breaking.
 */
import { z } from "zod";
import { router, authedProcedure, aiFollowUpProcedure, aiProcedure } from "./middleware";
import { TRPCError } from "@trpc/server";
import { db } from "./queries/connection";
import {
  forgetConversationSummaries,
  withMemoryOwnerLock,
} from "./services/ai-memory/slot-store";
import {
  chatConversations,
  chatMessages,
  aiPendingActions,
  aiMemoryItems,
  aiMemoryEmbeddings,
  aiConversationSummaries,
  pendingClarifications,
} from "../db/schema";
import { eq, and, desc, sql } from "drizzle-orm";
import type { AIResponse } from "./services/ai-kernel/types";
import { invalidateMemoryUserCache } from "./services/ai-memory";
import { slotMeta } from "./services/ai-memory/slots";
import {
  cancelAction as runtimeCancelAction,
  confirmAction as runtimeConfirmAction,
} from "./services/action-runtime";
import {
  actOnDraft,
  payloadIn,
  runChatTurn,
  turnStatus,
  undoReceipt,
  type ChatUser,
} from "./services/agent/channels/chat";
import { translateBlock } from "./lib/messages/translate";
import { loadStarterContext } from "./services/agent/starters/context";
import { pickStarters, startersUsedToday } from "./services/agent/starters/pick";
import type { AppLanguage } from "../contracts/app-language";
import {
  AGENT_BLOCKS_VERSION,
  type AgentMessagePayload,
} from "../contracts/agent-blocks";

/** Decodes legacy structured responses stored on historical pre-agent messages. */
export function structuredFromToolResults(
  toolResults: unknown,
): AIResponse | undefined {
  let parsed: unknown = toolResults;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return undefined;
    }
  }
  if (!parsed || typeof parsed !== "object") return undefined;
  const record = parsed as Record<string, unknown>;
  const structured = record.structured;
  if (!structured || typeof structured !== "object") return undefined;

  const response = structured as AIResponse;
  const debug =
    response.debug &&
    typeof response.debug === "object" &&
    !Array.isArray(response.debug)
      ? response.debug
      : {};

  if (debug.responseSchemaVersion) return response;

  return {
    ...response,
    debug: {
      ...debug,
      responseSchemaVersion: 0,
      historicalStructuredResponse: true,
    },
  };
}

/** The signed-in user as the agent's channels take it. */
function chatUserOf(user: {
  id: number;
  type: string;
  plan?: string | null;
  role?: string | null;
}): ChatUser {
  return {
    id: user.id,
    type: user.type === "local" ? "local" : "oauth",
    plan: user.plan || "free",
    role: user.role || "user",
  };
}

/** The agent's structured part of a stored message (`toolResults.agent`), when it has one of a version the app reads. */
function agentPayloadOf(
  toolResults: unknown,
  language: AppLanguage,
): AgentMessagePayload | undefined {
  const agent = (toolResults as { agent?: AgentMessagePayload } | null)?.agent;
  return agent &&
    agent.version === AGENT_BLOCKS_VERSION &&
    Array.isArray(agent.blocks)
    ? payloadIn(agent, language)
    : undefined;
}

export const chatRouter = router({
  /**
   * Send a message to the AI assistant (unified agent, decision 0077).
   * Clients that support SSE streaming call `POST /api/chat/stream` directly.
   */
  sendMessage: aiProcedure
    .input(
      z.object({
        message: z.string().min(1).max(2000),
        conversationId: z.number().optional(),
        clientTurnId: z
          .string()
          .regex(/^[A-Za-z0-9_-]{12,80}$/)
          .optional(),
        devQaBypassDailyLimit: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      // Development-only QA bypass flag is ignored in production.
      const _devQaBypassDailyLimit =
        process.env.NODE_ENV !== "production" &&
        input.devQaBypassDailyLimit === true;
      void _devQaBypassDailyLimit;

      const turn = await runChatTurn({
        user: chatUserOf(ctx.user),
        channel: "chat",
        message: input.message,
        conversationId: input.conversationId,
        clientTurnId: input.clientTurnId,
        language: ctx.language,
        signal: AbortSignal.timeout(100_000),
        sink: () => undefined,
      });

      return {
        response: turn.response,
        conversationId: turn.conversationId,
        messageId: turn.messageId,
        tokensUsed: turn.tokensUsed,
        model: turn.model,
        toolsUsed: turn.toolsUsed,
        agent: payloadIn(turn.payload, ctx.language ?? "ar"),
        ledgerChanged: turn.ledgerChanged,
        recordedExpenseIds: turn.recordedExpenseIds,
        // Kept null for backward compatibility with older clients expecting the legacy field.
        structured: null as AIResponse | null,
      };
    }),

  /** Confirms a legacy pending action stored in `ai_pending_actions`. */
  confirmAction: aiFollowUpProcedure
    .input(
      z.object({
        actionId: z.number().int().positive(),
        conversationId: z.number().int().positive().optional(),
        confirmationPhrase: z.string().max(100).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return runtimeConfirmAction(
        {
          userId: ctx.user.id,
          userType: ctx.user.type,
          userPlan: ctx.user.plan || "free",
          conversationId: input.conversationId,
        },
        input.actionId,
        { phrase: input.confirmationPhrase },
      );
    }),

  /** Cancels a legacy pending action stored in `ai_pending_actions`. */
  cancelAction: aiFollowUpProcedure
    .input(
      z.object({
        actionId: z.number().int().positive(),
        conversationId: z.number().int().positive().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return runtimeCancelAction(
        {
          userId: ctx.user.id,
          userType: ctx.user.type,
          userPlan: ctx.user.plan || "free",
          conversationId: input.conversationId,
        },
        input.actionId,
      );
    }),

  /**
   * What became of a message whose answer never reached the app (the connection dropped): its answer when there is
   * one, `running` while it is being written, `stopped` when sending the same message again finishes it, `none` when
   * nothing was done. Only reads.
   */
  turnStatus: authedProcedure
    .input(
      z.object({
        clientTurnId: z.string().regex(/^[A-Za-z0-9_-]{12,80}$/),
        conversationId: z.number().int().positive().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const status = await turnStatus(chatUserOf(ctx.user), input);
      if (status.state !== "done") return { state: status.state, answer: null };
      const { payload, ...answer } = status.answer;
      return { state: status.state, answer: { ...answer, agent: payloadIn(payload, ctx.language ?? "ar") } };
    }),

  /** Tells the mobile app the active engine and streamed route. */
  agentInfo: authedProcedure.query(async () => {
    return {
      engine: "agent" as const,
      blocksVersion: AGENT_BLOCKS_VERSION,
      streamPath: "/api/chat/stream",
    };
  }),

  /** A tap on an agent draft's card: confirm runs it through the app's procedures; cancel drops it. */
  draftAction: aiFollowUpProcedure
    .input(
      z.object({
        conversationId: z.number().int().positive(),
        draftId: z.string().regex(/^dr_[A-Za-z0-9_-]{4,40}$/),
        action: z.enum(["confirm", "cancel"]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const result = await actOnDraft(chatUserOf(ctx.user), input);
      return result.block
        ? { ...result, block: translateBlock(result.block, ctx.language ?? "ar") }
        : result;
    }),

  /**
   * A card's undo, within the undo window: the entries a receipt recorded are deleted, and with `deleted` (the card of
   * a deletion) the entries it removed come back.
   */
  undoReceipt: aiFollowUpProcedure
    .input(
      z.object({
        conversationId: z.number().int().positive(),
        expenseIds: z.array(z.number().int().positive()).min(1).max(30),
        deleted: z.boolean(),
      }),
    )
    .mutation(async ({ ctx, input }) =>
      undoReceipt(chatUserOf(ctx.user), input),
    ),

  /** Get user's conversation list. */
  getConversations: authedProcedure.query(async ({ ctx }) => {
    const conversations = await db
      .select()
      .from(chatConversations)
      .where(
        and(
          eq(chatConversations.userId, ctx.user.id),
          eq(chatConversations.userType, ctx.user.type),
        ),
      )
      .orderBy(desc(chatConversations.lastMessageAt))
      .limit(30);

    return conversations.map((c) => ({
      id: c.id,
      title: c.title,
      messageCount: c.messageCount,
      lastMessageAt: c.lastMessageAt,
      createdAt: c.createdAt,
      channel:
        (c.metadata as { channel?: string } | null)?.channel === "whatsapp"
          ? ("whatsapp" as const)
          : ("chat" as const),
    }));
  }),

  /** Get messages for a specific conversation. */
  getConversation: authedProcedure
    .input(
      z.object({
        conversationId: z.number(),
        limit: z.number().int().min(1).max(200).default(100).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const [conv] = await db
        .select()
        .from(chatConversations)
        .where(
          and(
            eq(chatConversations.id, input.conversationId),
            eq(chatConversations.userId, ctx.user.id),
            eq(chatConversations.userType, ctx.user.type),
          ),
        )
        .limit(1);

      if (!conv) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "المحادثة مش موجودة.",
        });
      }

      const limit = input.limit ?? 100;
      const messages = (
        await db
          .select()
          .from(chatMessages)
          .where(eq(chatMessages.conversationId, input.conversationId))
          .orderBy(desc(chatMessages.createdAt), desc(chatMessages.id))
          .limit(limit)
      ).reverse();

      return {
        conversation: {
          id: conv.id,
          title: conv.title,
          createdAt: conv.createdAt,
          channel:
            (conv.metadata as { channel?: string } | null)?.channel ===
            "whatsapp"
              ? "whatsapp"
              : "chat",
        },
        messages: messages
          .filter((m) => m.role === "user" || m.role === "assistant")
          .map((m) => ({
            id: m.id,
            role: m.role,
            content: m.content,
            createdAt: m.createdAt,
            structured: structuredFromToolResults(m.toolResults),
            agent: agentPayloadOf(m.toolResults, ctx.language ?? "ar"),
          })),
      };
    }),

  /** Delete a conversation and its messages. */
  clearConversation: authedProcedure
    .input(z.object({ conversationId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const [conv] = await db
        .select()
        .from(chatConversations)
        .where(
          and(
            eq(chatConversations.id, input.conversationId),
            eq(chatConversations.userId, ctx.user.id),
            eq(chatConversations.userType, ctx.user.type),
          ),
        )
        .limit(1);

      if (!conv) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "المحادثة مش موجودة.",
        });
      }

      await withMemoryOwnerLock(
        { userId: ctx.user.id, userType: ctx.user.type },
        async (tx) => {
          await tx
            .update(pendingClarifications)
            .set({ status: "ignored" })
            .where(
              and(
                eq(pendingClarifications.userId, ctx.user.id),
                eq(pendingClarifications.userType, ctx.user.type),
                eq(pendingClarifications.status, "pending"),
                sql`JSON_EXTRACT(${pendingClarifications.contextData}, '$.chatConversationId') = ${input.conversationId}`,
              ),
            );
          await tx
            .update(aiPendingActions)
            .set({ status: "cancelled", cancelledAt: new Date() })
            .where(
              and(
                eq(aiPendingActions.userId, ctx.user.id),
                eq(aiPendingActions.userType, ctx.user.type),
                eq(aiPendingActions.conversationId, input.conversationId),
                eq(aiPendingActions.status, "pending_confirmation"),
                sql`${aiPendingActions.idempotencyKey} LIKE 'chat-recording:%'`,
              ),
            );
          await tx
            .delete(chatMessages)
            .where(eq(chatMessages.conversationId, input.conversationId));
          await tx
            .delete(aiConversationSummaries)
            .where(
              eq(aiConversationSummaries.conversationId, input.conversationId),
            );
          await tx
            .delete(chatConversations)
            .where(
              and(
                eq(chatConversations.id, input.conversationId),
                eq(chatConversations.userId, ctx.user.id),
                eq(chatConversations.userType, ctx.user.type),
              ),
            );
        },
      );

      return { success: true };
    }),

  /** List active user memories (for memory management UI). */
  listMemories: authedProcedure.query(async ({ ctx }) => {
    const items = await db
      .select({
        id: aiMemoryItems.id,
        memoryType: aiMemoryItems.memoryType,
        content: aiMemoryItems.content,
        importance: aiMemoryItems.importance,
        createdAt: aiMemoryItems.createdAt,
        updatedAt: aiMemoryItems.updatedAt,
        metadata: aiMemoryItems.metadata,
      })
      .from(aiMemoryItems)
      .where(
        and(
          eq(aiMemoryItems.userId, ctx.user.id),
          eq(aiMemoryItems.userType, ctx.user.type),
          eq(aiMemoryItems.status, "active"),
        ),
      )
      .orderBy(desc(aiMemoryItems.updatedAt))
      .limit(100);

    const now = Date.now();
    return items.flatMap(({ metadata, ...item }) => {
      const until = slotMeta(metadata).validUntil;
      if (until && until.getTime() < now) return [];
      const source =
        metadata && typeof metadata === "object"
          ? (metadata as { source?: unknown }).source
          : undefined;
      return [
        { ...item, fromCall: source === "voice_call" || source === "voice" },
      ];
    });
  }),

  /** Forget/delete a specific user memory item. */
  forgetMemory: authedProcedure
    .input(z.object({ memoryId: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const owner = { userId: ctx.user.id, userType: ctx.user.type };
      await withMemoryOwnerLock(owner, async (tx) => {
        const scope = and(
          eq(aiMemoryItems.id, input.memoryId),
          eq(aiMemoryItems.userId, owner.userId),
          eq(aiMemoryItems.userType, owner.userType),
        );
        const [item] = await tx
          .select({ id: aiMemoryItems.id })
          .from(aiMemoryItems)
          .where(scope)
          .limit(1);
        if (!item)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "الذاكرة مش موجودة أو تم حذفها بالفعل.",
          });
        const { forgetInPendingCalls } =
          await import("./services/voice/post-call");
        await forgetInPendingCalls(owner, null, tx);
        await forgetConversationSummaries(tx, owner);
        await tx.delete(aiMemoryItems).where(scope);
        await tx
          .delete(aiMemoryEmbeddings)
          .where(
            and(
              eq(aiMemoryEmbeddings.memoryItemId, input.memoryId),
              eq(aiMemoryEmbeddings.userId, owner.userId),
              eq(aiMemoryEmbeddings.userType, owner.userType),
            ),
          );
      });
      await invalidateMemoryUserCache(owner.userId, owner.userType);
      return { success: true };
    }),

  /** Delete all saved memories, including replaced rows and vectors. */
  clearAllMemories: authedProcedure.mutation(async ({ ctx }) => {
    const owner = { userId: ctx.user.id, userType: ctx.user.type };
    const count = await withMemoryOwnerLock(owner, async (tx) => {
      const scope = and(
        eq(aiMemoryItems.userId, owner.userId),
        eq(aiMemoryItems.userType, owner.userType),
      );
      const items = await tx
        .select({ id: aiMemoryItems.id })
        .from(aiMemoryItems)
        .where(scope);
      const { forgetInPendingCalls } =
        await import("./services/voice/post-call");
      await forgetInPendingCalls(owner, null, tx);
      await forgetConversationSummaries(tx, owner);
      await tx.delete(aiMemoryItems).where(scope);
      await tx
        .delete(aiMemoryEmbeddings)
        .where(
          and(
            eq(aiMemoryEmbeddings.userId, owner.userId),
            eq(aiMemoryEmbeddings.userType, owner.userType),
          ),
        );
      return items.length;
    });
    await invalidateMemoryUserCache(owner.userId, owner.userType);
    return { success: true, count };
  }),

  /**
   * The questions the chat opens with: up to four, chosen from this person's own records and written in the app's
   * language (api/services/agent/starters/). What is shown is what is sent when it is tapped.
   */
  getQuickActions: authedProcedure.query(async ({ ctx }) => {
    const user = { userId: ctx.user.id, userType: ctx.user.type };
    const [opening, usedToday] = await Promise.all([loadStarterContext(user), startersUsedToday(user)]);
    return pickStarters(opening, ctx.language ?? "ar", { usedToday });
  }),
});
