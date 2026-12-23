/**
 * What an assistant answer shows besides its words, in the app's chat (and as short text on WhatsApp). The call's
 * cards (`contracts/voice-protocol.ts`) are reused as they are, so one tool answer looks the same in the call and the
 * chat; the chat adds a receipt of what was just recorded, a table, a chart and suggested replies.
 * The shape is versioned: an app that meets a newer version or an unknown kind shows the text only.
 */
import type { VoiceDraftCard, VoiceFactCard, VoiceGuideCard, VoicePriceCard } from "./voice-protocol";

export const AGENT_BLOCKS_VERSION = 1;

/** What was just recorded, or deleted (`deleted`), with the undo it offers until `undoUntil`. */
export interface AgentReceiptBlock {
  kind: "receipt";
  title: string;
  items: Array<{ label: string; amount: number; category?: string; direction?: "in" | "out"; date?: string }>;
  expenseIds: number[];
  /** Instant (ISO) until which a tap undoes it without a phrase; absent when it can no longer be undone here. */
  undoUntil?: string;
  /** The entry was deleted: its undo brings it back. */
  deleted?: boolean;
  /** Set once undone. */
  undone?: boolean;
  /** Lines whose entry was deleted later, with the place each one had: undoing the deletion puts it back there. */
  removed?: Array<{ expenseId: number; at: number; item: AgentReceiptBlock["items"][number] }>;
}

export interface AgentTableBlock {
  kind: "table";
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  period?: string;
}

export interface AgentChartBlock {
  kind: "chart";
  title: string;
  chart: "bar" | "line" | "pie";
  points: Array<{ label: string; value: number }>;
  unit?: string;
  period?: string;
}

export interface AgentQuickRepliesBlock {
  kind: "quick_replies";
  replies: string[];
}

export type AgentBlock =
  | VoiceFactCard
  | VoiceDraftCard
  | VoiceGuideCard
  | VoicePriceCard
  | AgentReceiptBlock
  | AgentTableBlock
  | AgentChartBlock
  | AgentQuickRepliesBlock;

/** The kinds this version defines; anything else is dropped by a client that does not know it. */
export const AGENT_BLOCK_KINDS = ["fact", "draft", "guide", "price", "receipt", "table", "chart", "quick_replies"] as const;

/** The structured part of an assistant message, stored with it and sent to the app. */
export interface AgentMessagePayload {
  version: typeof AGENT_BLOCKS_VERSION;
  blocks: AgentBlock[];
  /** Ids of expenses this message recorded, so the app refreshes the ledger. */
  recordedExpenseIds?: number[];
  /** True when the message changed the ledger (recorded, edited, undone). */
  ledgerChanged?: boolean;
}
