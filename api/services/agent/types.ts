/**
 * The agent's shared shapes: one assistant (the call's tools, facts and drafts) answering in text channels — the app's
 * chat and WhatsApp. The voice call keeps its own gateway and uses the same tools (api/services/voice/brain).
 */
import type { ToolDeclaration } from "../voice/engine/types";

export type AgentChannel = "chat" | "whatsapp";

/** One model call in the agent's loop, in a provider-neutral shape. */
export interface AgentToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export type AgentTurnItem =
  | { role: "user"; text: string }
  /** `raw`: the provider's own parts (Gemini thought signatures), sent back unchanged. */
  | { role: "model"; text: string; calls: AgentToolCall[]; raw?: unknown[] }
  | { role: "tool"; results: Array<{ id: string; name: string; response: Record<string, unknown> }> };

export interface AgentStepInput {
  /** Instructions and the parts of the prompt that never change for this user (cached by providers that cache). */
  system: string;
  /** What changes per user but not per turn: the user's snapshot and the conversation summary. */
  context: string;
  items: AgentTurnItem[];
  tools: ToolDeclaration[];
  maxOutputTokens: number;
  signal: AbortSignal;
  /** Plan tier for the admin's routes. */
  tier: "free" | "pro" | "ultra";
  /** Stable per user and channel: OpenAI's cache routing key. */
  cacheKey: string;
  /** A conversation stays on the route that answered its first step (thought signatures belong to that model). */
  pinned?: { provider: string; model: string };
  /** Called with each piece of answer text as the provider streams it. */
  onText?: (delta: string) => void;
}

export interface AgentFailedAttempt {
  provider: string;
  providerId: number | null;
  model: string;
  outcome: string;
  httpStatus: number;
  latencyMs: number;
}

export interface AgentStepAnswer {
  provider: string;
  providerId: number | null;
  model: string;
  text: string;
  calls: AgentToolCall[];
  raw?: unknown[];
  promptTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  costUsd: number;
  /** False when no admin or published price was found for this model. */
  priced?: boolean;
  latencyMs: number;
  finishReason?: string;
  /** Routes that failed before this route answered. */
  failedAttempts?: AgentFailedAttempt[];
}

/** What a turn tells the client while it works and when it is done. */
export type AgentEvent =
  /** The message is stored and is being answered in this conversation: from here on the answer outlives the connection. */
  | { type: "accepted"; conversationId: number }
  | { type: "status"; status: "thinking" | "looking_up" | "analyzing" | "saving" | "guide" | "market" | "memory" }
  | { type: "delta"; text: string }
  | { type: "block"; block: import("../../../contracts/agent-blocks").AgentBlock }
  | { type: "notice"; text: string };

export type AgentEventSink = (event: AgentEvent) => void;
