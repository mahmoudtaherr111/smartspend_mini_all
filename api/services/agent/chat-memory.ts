/**
 * What the chat and WhatsApp remember, decided by a model the way the call's summary decides it (post-call.ts): a few
 * short facts about the user in the third person, with a slot so a newer value replaces the older, refusals and
 * follow-ups that expire, and nothing that is a question, a single recorded expense or something the app already
 * holds. The word rules (memory-writer.ts) kept the user's own sentences, questions included («عايز اشتري ايفون…؟»
 * as a fact, «نلغي اشتراك كلود بكره» as a dislike); they now only decide when it is worth asking, and keep the
 * conversation's capsule. Runs after the reply, in the background; its cost is the assistant's (`<channel>_memory`).
 */
import { and, eq, inArray } from "drizzle-orm";
import { foldArabicLetters } from "../../../contracts/arabic-text";
import { aiMemoryItems } from "../../../db/schema";
import { hasAiConsent } from "../../lib/ai-consent";
import { recordAiLedger } from "../../lib/ai-ledger";
import { businessDateKey } from "../../lib/app-time";
import { createLogger } from "../../lib/log";
import { invalidateMemoryUserCache } from "../ai-memory";
import { enforceMemoryCaps } from "../ai-memory/caps";
import { isQuestionOrRequest } from "../ai-memory/memory-writer";
import { slotExpiry } from "../ai-memory/slots";
import { observedMemoryTime, putMemory, withMemoryOwnerLock } from "../ai-memory/slot-store";
import { contentHash } from "../ai-memory/text-utils";
import type { TranscriptLine } from "../voice/gateway/store";
import { databaseDeps, MEMORY_SYSTEM, memoryPrompt, readCallMemory, type CallMemory } from "../voice/post-call";
import { askTextModel, textModelFailureMeta } from "../voice/text-model";
import type { AgentChannel } from "./types";

const log = createLogger("agent-memory");

/** The call's rules, read as a chat: same facts, slots, refusals, follow-ups and things never kept. Built on use. */
export function chatMemorySystem(): string {
  return MEMORY_SYSTEM.replace("the words of one phone call", "the latest messages of a chat in the app")
    .replace("for the next call", "for the next conversation")
    .replaceAll("later calls", "later conversations")
    .replaceAll("this call", "this chat")
    .replaceAll("in the call", "in the chat")
    .replace(
      "- summary: at most two short sentences in Egyptian Arabic about what the call was about and what was decided or done.\n  No greetings. Empty when the user said almost nothing.",
      "- summary: always an empty string (the app keeps the chat's own summary).",
    );
}

/**
 * Worth asking the model: the user said something about themselves (a payday, a debt, a recurring bill, a family
 * event, a plan, a liking, a limit, a reminder) in Arabic, English or Franco, not a question.
 */
const ABOUT_THEM_ARABIC =
  /(?:^|\s)(?:افتكر|تفتكر|فكرني|متنساش|ما تنساش|خلي بالك|عليا|بقبض|قبضي|مرتبي|راتبي|دخلي|ايجار|ايجاري|الايجار|قسط|اقساط|دين|ديون|سلفه|سلف|مديون|بدفع|بصرف علي|مدرسه|للمدرسه|المدرسه|جامعه|للجامعه|الجامعه|جمعيه|التزام|هدفي|نفسي|بحوش|ناوي|ناويه|بخطط|خطتي|هشتري|بحب|مش بحب|مابحبش|بفضل|مش عايز|متكلمنيش|ماتكلمنيش|بلاش تكلمني|اتجوز|هتجوز|متجوز|متجوزه|مراتي|جوزي|خطيبي|خطيبتي|حامل|ولاده|الولاده|عندي عيال|ولادي|اولادي|ابني|بنتي|اهلي|عيلتي|اسرتي|شغلي|بشتغل|شغال|شغاله|مشروعي|عندي\s+(?:عربيه|شقه|بيت|عيال|اطفال|قرض|فيزا|كارت|شغل|التزام|مشكله))(?=\s|$|[.,!،؛])/;

const ABOUT_THEM_ENGLISH =
  /\b(?:remember|don'?t forget|keep in mind|note that|don'?t (?:talk|bring up|suggest|push)|i(?:'d| would) (?:like|prefer|rather)|i(?:'m| am) (?:saving|married|pregnant|expecting|planning|working)|i(?:'ve| have) (?:got )?a (?:loan|debt|car|mortgage|installment|baby|child)|i (?:like|love|hate|prefer|avoid|don'?t like|don'?t want|earn|make|get paid|pay|owe|save|want to (?:save|buy)|plan to|work as|work at|have kids)|we (?:have|pay|owe|save|plan|are saving)|my (?:salary|paycheck|payday|income|rent|mortgage|installment|debt|loan|budget|goal|plan|job|work|wife|husband|fiancee?|kids?|children|son|daughter|family|parents|car|apartment|school|tuition)|pregnant|baby due)\b/i;

const ABOUT_THEM_FRANCO =
  /\b(?:efteker|ftkr|matensash|ma tensash|5aly balak|khaly balak|3alaya|3alya|ba2bad|baqbad|morataby|mortaby|ratby|da5ly|dakhly|egar|igar|2est|qest|a2sat|deyn|dyon|solfa|salfa|hadafy|nefsy|ba7awesh|ba7wsh|ba7eb|msh ba7eb|bafadal|shoghly|bashtaghal|metgawez|meraty|gozy|3andy|3andi|badfa3|badfa|madrasa|welada|7amel)\b/i;

export function worthRemembering(message: string): boolean {
  if (isQuestionOrRequest(message)) return false;
  const folded = foldArabicLetters(message);
  return ABOUT_THEM_ARABIC.test(folded) || ABOUT_THEM_ENGLISH.test(message) || ABOUT_THEM_FRANCO.test(message);
}

/** The facts the model chose, written as the call writes them (slots, replacement, expiry, caps), source the chat. */
async function writeFacts(
  user: { userId: number; userType: string },
  channel: AgentChannel,
  conversationId: number,
  memory: CallMemory,
  persona?: string,
): Promise<number> {
  const said = new Date();
  const day = businessDateKey(said);
  const facts = memory.facts.filter((fact) => !isQuestionOrRequest(fact.content));
  if (!facts.length && !memory.closes.length) return 0;
  await withMemoryOwnerLock(user, async (tx) => {
    for (const fact of facts) {
      const until = fact.slot ? slotExpiry(fact.slot, said) : null;
      await putMemory(
        tx,
        user,
        {
          userId: user.userId,
          userType: user.userType,
          memoryType: fact.type,
          content: fact.content,
          contentHash: contentHash(fact.content),
          importance: fact.importance,
          status: "active",
          sourceConversationId: conversationId,
          metadata: {
            source: channel,
            conversationId,
            day,
            extractedBy: "agent_model",
            // Which assistant heard it (decision 0085), so the other one can say where it came from.
            ...(persona ? { persona } : {}),
            ...(fact.slot ? { slot: fact.slot } : {}),
            ...(until ? { validUntil: until.toISOString() } : {}),
          },
        },
        said,
        fact.replaces,
      );
    }
    if (memory.closes.length) {
      const scope = and(eq(aiMemoryItems.userId, user.userId), eq(aiMemoryItems.userType, user.userType));
      const candidates = await tx
        .select({ id: aiMemoryItems.id, metadata: aiMemoryItems.metadata })
        .from(aiMemoryItems)
        .where(and(scope, eq(aiMemoryItems.memoryType, "followup"), inArray(aiMemoryItems.id, memory.closes)));
      const settled = candidates.filter((row) => observedMemoryTime(row.metadata) <= said.getTime()).map((row) => row.id);
      if (settled.length) await tx.update(aiMemoryItems).set({ status: "done" }).where(and(scope, inArray(aiMemoryItems.id, settled)));
    }
    await enforceMemoryCaps(tx, user);
  });
  await invalidateMemoryUserCache(user.userId, user.userType).catch(() => undefined);
  return facts.length;
}

/** Asks the memory model about the latest turns and keeps what it chose. Never throws: memory is never worth a failed reply. */
export async function rememberFromChat(input: {
  user: { id: number; type: string };
  channel: AgentChannel;
  conversationId: number;
  turns: Array<{ role: "user" | "assistant"; content: string }>;
  /** What the user asked to forget in this turn: kept out whatever the words say. */
  forgotten?: string[];
  /** The assistant that answered the turn (decision 0085). */
  persona?: string;
}): Promise<number> {
  const owner = { userId: input.user.id, userType: input.user.type };
  try {
    // The turn may have run for a while since it was allowed.
    if (!(await hasAiConsent(input.user))) return 0;
    const existing = await databaseDeps.existing({ ...owner, endedAt: null });
    const lines: TranscriptLine[] = [
      ...input.turns.slice(-6).map((turn) => ({ role: turn.role, text: turn.content.slice(0, 600) }) as TranscriptLine),
      ...(input.forgotten ?? []).map((text) => ({ role: "forgotten", text }) as TranscriptLine),
    ];
    const startedAt = Date.now();
    let answer;
    try {
      answer = await askTextModel({
        modelSetting: "voice_memory_model",
        defaultModel: "gemini-3.5-flash-lite",
        system: chatMemorySystem(),
        prompt: memoryPrompt(lines, existing),
        json: true,
        maxTokens: 2_048,
        timeoutMs: 20_000,
      });
    } catch (modelError) {
      const { outcome, httpStatus } = textModelFailureMeta(modelError);
      void recordAiLedger({
        userId: owner.userId,
        userType: owner.userType,
        channel: `${input.channel}_memory`,
        providerSlug: "gemini",
        modelId: "gemini-3.5-flash-lite",
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: Date.now() - startedAt,
        httpStatus,
        finishReason: outcome,
        outcome,
        conversationId: input.conversationId,
      }).catch(() => undefined);
      throw modelError;
    }
    void recordAiLedger({
      userId: owner.userId,
      userType: owner.userType,
      channel: `${input.channel}_memory`,
      providerSlug: "gemini",
      modelId: answer.model,
      promptTokens: answer.inputTokens,
      completionTokens: answer.outputTokens,
      latencyMs: Date.now() - startedAt,
      conversationId: input.conversationId,
    }).catch(() => undefined);
    const memory = readCallMemory(answer.text, existing, input.forgotten ?? []);
    if (!memory) return 0;
    return await writeFacts(owner, input.channel, input.conversationId, memory, input.persona);
  } catch (error) {
    log.warn({ err: error, event: "agent.memory_model_failed" }, "The chat's memory was not written");
    return 0;
  }
}
