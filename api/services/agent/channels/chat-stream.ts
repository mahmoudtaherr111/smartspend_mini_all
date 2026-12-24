/**
 * `POST /api/chat/stream`: one chat turn whose answer reaches the app as it is written (server-sent events). Events:
 * `accepted` (the message is stored, in this conversation), `status` (what the assistant is doing), `delta` (checked text), `block` (a card), `notice`, then `done` with the
 * stored message, or `error`. Signed in like tRPC (`createContext`: the Bearer token or the cookie), limited like
 * `aiProcedure`. A dropped connection does not stop the turn: what it records is kept, the answer is stored, and the
 * app asks for it (`chat.turnStatus`), or sends again with the same `clientTurnId`, which gets the same answer instead
 * of a second turn. A `ping` every 15 seconds tells a quiet connection from a dead one.
 */
import type { Context as HonoContext } from "hono";
import { streamSSE } from "hono/streaming";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { AI_CONSENT_LIMIT_KIND } from "../../../../contracts/ai-consent";
import type { AppLanguage } from "../../../../contracts/app-language";
import { aiRateLimiter } from "../../../middleware";
import { AI_CONSENT_NEEDED, hasAiConsent } from "../../../lib/ai-consent";
import { createLogger } from "../../../lib/log";
import { translateBlock, translateText } from "../../../lib/messages/translate";
import type { AgentEvent } from "../types";
import { payloadIn, runChatTurn, type ChatUser } from "./chat";

const log = createLogger("agent-stream");

const input = z.object({
  message: z.string().min(1).max(2000),
  conversationId: z.number().int().positive().optional(),
  clientTurnId: z.string().regex(/^[A-Za-z0-9_-]{12,80}$/).optional(),
});

/** How long a turn may run before the stream gives up on it (its result is still stored for a retry). */
const TURN_MS = 100_000;

export async function streamChatTurn(
  c: HonoContext,
  user: { id: number; type: string; plan?: string | null; role?: string | null },
  body: unknown,
  language: AppLanguage = "ar",
): Promise<Response> {
  const parsed = input.safeParse(body);
  if (!parsed.success) return c.json({ error: { code: "BAD_REQUEST", message: translateText("الرسالة مش مفهومة.", language) } }, 400);
  try {
    await aiRateLimiter.hit(`ai:${user.type}:${user.id}`, "طلبات الذكاء الاصطناعي كتير جداً! استنى شوية وحاول تاني.");
  } catch (error) {
    return c.json({ error: { code: "TOO_MANY_REQUESTS", message: translateText(error instanceof Error ? error.message : "استنى شوية.", language) } }, 429);
  }
  if (!(await hasAiConsent(user))) {
    return c.json({ error: { code: "FORBIDDEN", limitKind: AI_CONSENT_LIMIT_KIND, message: translateText(AI_CONSENT_NEEDED, language) } }, 403);
  }
  const chatUser: ChatUser = {
    id: user.id,
    type: user.type === "local" ? "local" : "oauth",
    plan: user.plan || "free",
    role: user.role || "user",
  };
  c.header("Cache-Control", "no-cache, no-transform");
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (stream) => {
    // Events go out in order, one after another.
    let queue: Promise<void> = Promise.resolve();
    let open = true;
    stream.onAbort(() => {
      open = false;
    });
    const send = (event: string, data: unknown) => {
      queue = queue.then(async () => {
        if (!open) return;
        try {
          await stream.writeSSE({ event, data: JSON.stringify(data) });
        } catch {
          open = false;
        }
      });
    };
    const heartbeat = setInterval(() => send("ping", {}), 15_000);
    try {
      const result = await runChatTurn({
        user: chatUser,
        channel: "chat",
        message: parsed.data.message,
        conversationId: parsed.data.conversationId,
        clientTurnId: parsed.data.clientTurnId,
        language,
        signal: AbortSignal.timeout(TURN_MS),
        sink: (event: AgentEvent) => send(event.type, event.type === "block" ? { ...event, block: translateBlock(event.block, language) } : event),
      });
      const payload = payloadIn(result.payload, language);
      send("done", { ...result, payload, agent: payload });
    } catch (error) {
      const code = error instanceof TRPCError ? error.code : "INTERNAL_SERVER_ERROR";
      const message = error instanceof TRPCError ? error.message : "حصلت مشكلة وأنا بجهز الرد. جرّب تاني كمان شوية.";
      if (!(error instanceof TRPCError)) log.warn({ err: error, event: "agent.stream_failed" }, "A streamed chat turn failed");
      send("error", { code, message: translateText(message, language), ...(error instanceof TRPCError && error.cause ? { cause: error.cause } : {}) });
    } finally {
      clearInterval(heartbeat);
      await queue;
    }
  });
}
