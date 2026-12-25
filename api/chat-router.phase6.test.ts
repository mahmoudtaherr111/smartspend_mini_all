import { describe, it, expect, beforeEach, vi } from "vitest";
import { chatRouter } from "./chat-router";
import { aiConversationSummaries, aiMemoryItems, aiPendingActions, chatConversations, pendingClarifications } from "../db/schema";

const { dbMock, selectQueries, updateQueries, deleteQueries } = vi.hoisted(
  () => {
    const selectQueries: Array<Record<string, unknown>> = [];
    const updateQueries: Array<Record<string, unknown>> = [];
    const deleteQueries: Array<Record<string, unknown>> = [];

    const dbMock: any = {
      transaction: vi.fn(async (callback: (tx: any) => Promise<unknown>) => callback(dbMock)),
      select: vi.fn((fields?: Record<string, unknown>) => {
        selectQueries.push(fields ?? {});
        const selectChain: any = {
          from: vi.fn(() => selectChain),
          where: vi.fn(() => selectChain),
          orderBy: vi.fn(() => selectChain),
          limit: vi.fn(() => selectChain),
          for: vi.fn(() => selectChain),
          leftJoin: vi.fn(() => selectChain),
          groupBy: vi.fn(() => selectChain),
          then: (resolve: any) => {
          if (fields && "memoryType" in fields) {
            return resolve([
              {
                id: 101,
                memoryType: "preference",
                content: "بفضل تصنيف الأكل على فئة المطاعم",
                importance: 80,
                createdAt: new Date(),
                updatedAt: new Date(),
              },
            ]);
          }
          if (fields && "id" in fields) {
            return resolve([{ id: 101, userId: 42, userType: "oauth" }]);
          }
          return resolve([{ id: 101, userId: 42, userType: "oauth" }]);
        },
        };
        return selectChain;
      }),
      execute: vi.fn(async () => []),
      insert: vi.fn(() => ({
        values: vi.fn(() => ({ onDuplicateKeyUpdate: vi.fn(async () => []) })),
      })),
      update: vi.fn((table: unknown) => {
      return {
        set: vi.fn((values: Record<string, unknown>) => {
          updateQueries.push({ table, values });
          return {
            where: vi.fn(() => Promise.resolve([{ affectedRows: 1 }])),
          };
        }),
      };
    }),
      delete: vi.fn((table: unknown) => {
      return {
        where: vi.fn((condition: unknown) => {
          deleteQueries.push({ table, condition });
          return Promise.resolve([{ affectedRows: 1 }]);
        }),
      };
    }),
    };

    return { dbMock, selectQueries, updateQueries, deleteQueries };
  },
);

vi.mock("./queries/connection", () => ({
  db: dbMock,
}));

// A call whose summary is still pending is told what was forgotten (api/services/voice/post-call.ts).
const forgetInPendingCalls = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("./services/voice/post-call", () => ({ forgetInPendingCalls }));

describe("chat router phase 6 memory controls & privacy", () => {
  beforeEach(() => {
    selectQueries.length = 0;
    updateQueries.length = 0;
    deleteQueries.length = 0;
    vi.clearAllMocks();
  });

  const caller = chatRouter.createCaller({
    user: {
      id: 42,
      type: "oauth",
      name: "Ahmed EGP User",
      email: "ahmed@example.com",
      role: "user",
      plan: "pro",
    },
    req: new Request("http://localhost/trpc"),
    ip: "127.0.0.1",
  });

  it("listMemories retrieves only active memories scoped to the current user", async () => {
    const result = await caller.listMemories();

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: 101,
      memoryType: "preference",
      content: "بفضل تصنيف الأكل على فئة المطاعم",
    });
    expect(dbMock.select).toHaveBeenCalled();
  });

  it("forgetMemory deletes the memory item and its embeddings, keeping nothing behind a status", async () => {
    const result = await caller.forgetMemory({ memoryId: 101 });

    expect(result).toEqual({ success: true });
    expect(deleteQueries.some((query) => query.table === aiMemoryItems)).toBe(
      true,
    );
    expect(deleteQueries.length).toBe(2);
    expect(forgetInPendingCalls).toHaveBeenCalledWith(
      { userId: 42, userType: "oauth" },
      null,
      dbMock,
    );
    expect(dbMock.insert).toHaveBeenCalledWith(aiConversationSummaries);
  });

  it("clearAllMemories deletes the user's memories and embeddings, and the words of calls not yet summarized", async () => {
    const result = await caller.clearAllMemories();

    expect(result.success).toBe(true);
    // Memories are deleted, not marked; the one update is the conversations' mark of what was already read.
    expect(updateQueries.map((query) => query.table)).toEqual([chatConversations]);
    expect(deleteQueries.length).toBe(2);
    expect(forgetInPendingCalls).toHaveBeenCalledWith(
      { userId: 42, userType: "oauth" },
      null,
      dbMock,
    );
  });

  it("clearConversation deletes conversation, messages, and summaries but preserves active memories", async () => {
    const result = await caller.clearConversation({ conversationId: 555 });

    expect(result).toEqual({ success: true });
    expect(deleteQueries.length).toBe(3); // chatMessages, summaries, and chatConversations
    expect([...updateQueries, ...deleteQueries].some(query => query.table === aiMemoryItems)).toBe(false);
    expect(updateQueries).toEqual([
      { table: pendingClarifications, values: { status: "ignored" } },
      { table: aiPendingActions, values: expect.objectContaining({ status: "cancelled" }) },
    ]);
  });
});
