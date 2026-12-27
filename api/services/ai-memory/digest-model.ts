/**
 * The one place the memory pass calls a text model: rewriting a month's joined call summaries as a short digest. It goes
 * through the same text path as the post-call summary (`askTextModel`, the `voice_memory_model` setting), the budget is
 * checked before the call (the admin's daily cap, `assertDailyAiCost`), and the call is recorded in the AI ledger
 * under the channel `memory_digest` whatever the answer, so the cost of keeping a memory is a number an admin can see.
 *
 * The answer is held to a strict shape and to three rules a model cannot talk its way around: nothing the call never
 * keeps (age, gender, health, religion, judgments), no number that was not in what it was given, and a sensible length.
 * An answer that breaks one is dropped, and the joined text stays until the next night.
 */
import { z } from "zod";
import { hasAiConsent } from "../../lib/ai-consent";
import { recordAiLedger } from "../../lib/ai-ledger";
import { assertDailyAiCost } from "../../lib/feature-switches";
import { createLogger } from "../../lib/log";
import { neverKeptUnasked } from "../voice/brain/never-kept";
import { askTextModel, textModelFailureMeta } from "../voice/text-model";
import { numbersIn } from "./profile-route";

const log = createLogger("memory-digest");

export const DIGEST_SYSTEM = `You merge the short summaries of several phone calls in one month, between a user in Egypt and their money assistant, into one digest the assistant reads before the next call. Answer with JSON only: {"digest": "..."}

- At most three short sentences in Egyptian Arabic, about the user in the third person.
- Keep what was decided, agreed, planned or left open, and what the user said they like or do not want. Drop greetings and small talk.
- Use only what is in the input. Do not add a number, a name or a date that is not there.
- Never include age, gender, health, religion, politics, or any judgment of the person's character or state of mind.`;

const answerSchema = z.object({ digest: z.string().trim().min(20).max(600) }).strict();

/** What the model may say: the text it was given is the only source of its numbers. */
export function checkDigest(answer: unknown, source: string): string | null {
  const parsed = answerSchema.safeParse(answer);
  if (!parsed.success) return null;
  const digest = parsed.data.digest.replace(/\s+/g, " ");
  if (neverKeptUnasked(digest)) return null;
  const known = new Set(numbersIn(source));
  if (numbersIn(digest).some((value) => !known.has(value))) return null;
  return digest;
}

function parseAnswer(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

export interface DigestAsk {
  (owner: { userId: number; userType: string }, month: string, source: string): Promise<string | null>;
}

/** Rewrites one month's joined summaries; null when the person's yes to AI reading does not hold, the budget is spent, the model failed, or its answer was refused. */
export const askDigestModel: DigestAsk = async (owner, month, source) => {
  try {
    if (!(await hasAiConsent({ id: owner.userId, type: owner.userType }))) return null;
    await assertDailyAiCost();
  } catch {
    return null;
  }
  const startedAt = Date.now();
  try {
    const answer = await askTextModel({
      modelSetting: "voice_memory_model",
      defaultModel: "gemini-3.8-flash",
      system: DIGEST_SYSTEM,
      prompt: `MONTH: ${month}\nSUMMARIES:\n${source}`,
      json: true,
      maxTokens: 2_048,
    });
    void recordAiLedger({
      userId: owner.userId,
      userType: owner.userType,
      channel: "memory_digest",
      providerSlug: "gemini",
      modelId: answer.model,
      promptTokens: answer.inputTokens,
      completionTokens: answer.outputTokens,
      latencyMs: Date.now() - startedAt,
    });
    return checkDigest(parseAnswer(answer.text), source);
  } catch (error) {
    const { outcome, httpStatus } = textModelFailureMeta(error);
    void recordAiLedger({
      userId: owner.userId,
      userType: owner.userType,
      channel: "memory_digest",
      providerSlug: "gemini",
      modelId: "gemini-3.8-flash",
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: Date.now() - startedAt,
      httpStatus,
      finishReason: outcome,
      outcome,
    });
    log.warn({ event: "memory.digest_failed", err: error }, "Digest not rewritten");
    return null;
  }
};
