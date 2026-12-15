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
 * Room for the conversation on top of the fixed text. Before 0075 the window was 16,000 and 8,000 tokens in all, and
 * the fixed text about 5,200 tokens plus the call's facts (a few hundred): the same room, held constant.
 */
export const CONVERSATION_ROOM = { trigger: 10_200, target: 2_200 };

/**
 * Tokens of the fixed text, estimated from its length: Google's own counter gave 2,517 tokens for the 10,364
 * characters of the instruction and 2,664 for the 9,163 characters of the tool declarations (2026-12-10). Arabic is
 * denser than English, so a long Arabic part is underestimated and the window comes out a little smaller, never
 * larger, than the room above.
 */
export function estimateFixedTokens(instruction: string, tools: ToolDeclaration[]): number {
  const toolChars = tools.reduce((sum, tool) => sum + JSON.stringify(tool).length, 0);
  return Math.round(instruction.length / 4.12 + toolChars / 3.44);
}

export function compressionFor(
  instruction: string,
  tools: ToolDeclaration[],
  room: { trigger: number; target: number } = CONVERSATION_ROOM,
): { triggerTokens: number; targetTokens: number } {
  const fixed = estimateFixedTokens(instruction, tools);
  return { triggerTokens: fixed + room.trigger, targetTokens: fixed + room.target };
}

export interface ContextStats {
  /** Model responses, each of which billed the whole context. */
  responses: number;
  promptText: number;
  promptAudio: number;
  maxPrompt: number;
  /** Responses whose context was much smaller than the one before: the window dropped old turns, or a renewal. */
  drops: number;
  renewals: number;
  /** The newest responses' context as [text, audio] tokens, oldest first. */
  recent: Array<[number, number]>;
}

const RECENT = 60;

/**
 * Counts what each response re-read, so a call's trace shows where its cost went turn by turn (the per-call totals
 * cannot tell resent audio from new speech), and so the call knows when old audio has piled up.
 */
export class ContextMeter {
  private stats: ContextStats = { responses: 0, promptText: 0, promptAudio: 0, maxPrompt: 0, drops: 0, renewals: 0, recent: [] };
  private lastTotal = 0;
  /** The newest response's context, by modality. */
  last = { audio: 0, total: 0 };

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
    this.last = { audio, total };
    s.recent.push([Math.max(0, total - audio), audio]);
    if (s.recent.length > RECENT) s.recent.shift();
  }

  renewed(): void {
    this.stats.renewals += 1;
    this.last = { audio: 0, total: 0 };
  }

  get renewals(): number {
    return this.stats.renewals;
  }

  /** Responses whose context shrank against the one before (the provider's window dropped old turns, or a renewal). */
  get drops(): number {
    return this.stats.drops;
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
