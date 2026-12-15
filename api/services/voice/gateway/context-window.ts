/**
 * What the live session re-reads on every turn, and how much of the conversation it keeps (decision 0075).
 *
 * Google bills a Live session's whole context again on every model response: the instruction and the tool
 * declarations (fixed), then the conversation, whose audio is billed at the audio rate. The sliding window counts all
 * of it, so a fixed trigger let a shorter instruction be refilled with older audio and saved nothing. The window is
 * therefore set as the instruction's own size plus a fixed room for the conversation: trimming the fixed text is a
 * real saving, and the conversation the model keeps does not change with it.
 */
import type { EngineUsage, ToolDeclaration } from "../engine/types";

/**
 * Room for the conversation on top of the fixed text. Measured on real 15-minute calls (2026-12-15): a 2,200-token
 * target left as little as 27 audio tokens after compression (under one second of speech), making the model lose the
 * active thread. 9,600 / 3,200 keeps the cost ceiling slightly tighter while preserving the last ~30–40 s of speech.
 */
export const CONVERSATION_ROOM = { trigger: 9_600, target: 3_200 };

/**
 * Tokens of the fixed text, estimated from its length: Google's own counter gave 2,517 tokens for the 10,364
 * characters of the instruction and 2,664 for the 9,163 characters of the tool declarations (2026-12-10). Arabic is
 * denser than Latin (~2.6 chars/token vs 4.12), so Arabic characters are counted at their own density instead of
 * underestimating the fixed instruction by ~400 tokens.
 */
export function estimateFixedTokens(instruction: string, tools: ToolDeclaration[]): number {
  const arabicChars = (instruction.match(/[\u0600-\u06FF]/g) ?? []).length;
  const otherChars = instruction.length - arabicChars;
  const toolChars = tools.reduce((sum, tool) => sum + JSON.stringify(tool).length, 0);
  return Math.round(otherChars / 4.12 + arabicChars / 2.6 + toolChars / 3.44);
}

export function compressionFor(
  instruction: string,
  tools: ToolDeclaration[],
): { triggerTokens: number; targetTokens: number } {
  const fixed = estimateFixedTokens(instruction, tools);
  return { triggerTokens: fixed + CONVERSATION_ROOM.trigger, targetTokens: fixed + CONVERSATION_ROOM.target };
}

export interface ContextStats {
  /** Model responses, each of which billed the whole context. */
  responses: number;
  promptText: number;
  promptAudio: number;
  maxPrompt: number;
  /** Responses whose context was much smaller than the one before: the window dropped old turns. */
  drops: number;
  /** The newest responses' context as [text, audio] tokens, oldest first. */
  recent: Array<[number, number]>;
}

const RECENT = 60;

/**
 * Counts what each response re-read, so a call's trace shows where its cost went turn by turn (the per-call totals
 * cannot tell resent audio from new speech).
 */
export class ContextMeter {
  private stats: ContextStats = { responses: 0, promptText: 0, promptAudio: 0, maxPrompt: 0, drops: 0, recent: [] };
  private lastTotal = 0;

  add(usage: EngineUsage): void {
    const total = usage.promptTotal || Object.values(usage.input).reduce((sum, n) => sum + n, 0);
    if (!total) return;
    const audio = usage.input.audio ?? 0;
    const s = this.stats;
    s.responses += 1;
    s.promptAudio += audio;
    s.promptText += Math.max(0, total - audio);
    s.maxPrompt = Math.max(s.maxPrompt, total);
    if (this.lastTotal && total < this.lastTotal * 0.75) s.drops += 1;
    this.lastTotal = total;
    s.recent.push([Math.max(0, total - audio), audio]);
    if (s.recent.length > RECENT) s.recent.shift();
  }

  snapshot(): ContextStats {
    return { ...this.stats, recent: this.stats.recent.map((pair) => [pair[0], pair[1]] as [number, number]) };
  }

  static restore(saved: ContextStats | undefined): ContextMeter {
    const meter = new ContextMeter();
    if (saved) meter.stats = { ...saved, recent: [...(saved.recent ?? [])] };
    return meter;
  }
}
