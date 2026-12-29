/**
 * The analyst: the call's deep thinking. The live session stays at MINIMAL (fast, reliable tool calls); a question
 * that needs several figures, a calculation in steps, a plan, a what-if or an investment comparison comes here. A
 * text model thinks at the level the question needs (low, medium, high; never above the plan's), reads the user's
 * records and computes with the call's own read-only tools, then answers in a strict shape. Every figure it reads or
 * computes lands in the call's fact ledger, so the live model may say it and the spoken-number check can verify it;
 * a sentence with a money figure that came from nowhere is dropped before the live model ever sees it.
 */
import { recordAiLedger } from "../../../lib/ai-ledger";
import { businessDateKey } from "../../../lib/app-time";
import { createLogger } from "../../../lib/log";
import type { ToolRunOutcome } from "../gateway/call-session";
import { extractSpokenNumbers } from "../brain/validator";
import type { ToolContext, VoiceTool } from "../brain/tools/types";
import { AnalystModelError, type AnalystLevel } from "./gemini";
import { analystProviderStep, type AnalystTurn } from "./providers";

const log = createLogger("voice-analyst");

/** Steps, time and output per level: the caller waits on the line, so each level has a hard deadline. */
export const LEVEL_BUDGET: Record<AnalystLevel, { steps: number; ms: number; maxOutputTokens: number }> = {
  low: { steps: 4, ms: 8_000, maxOutputTokens: 1_200 },
  medium: { steps: 5, ms: 15_000, maxOutputTokens: 1_800 },
  high: { steps: 7, ms: 20_000, maxOutputTokens: 2_500 },
};

const ORDER: AnalystLevel[] = ["low", "medium", "high"];

/**
 * The time kept for the answer itself: once at most this much is left, the next step is the last, without tools, so a
 * slow read never leaves the model no time to write what it found.
 */
export const ANSWER_RESERVE_MS = 5_000;

/** Said when the analysis could not finish: the call answers from what was read, and never talks about the timing. */
export const PARTIAL_SAY =
  "جاوب المستخدم دلوقتي من الأرقام اللي في read بكلامك، في جملتين، وقول إن دي الصورة اللي قدرت أجمعها. متقولش إن الحسبة أو التحليل خد وقت أو فشل. لو الأرقام مش كفاية، اسأله سؤال واحد يضيّق المطلوب.";

/** The depth the live model asked for, clamped to what the plan allows. */
export function chooseLevel(asked: unknown, max: "off" | AnalystLevel): AnalystLevel | null {
  if (max === "off") return null;
  const wanted: AnalystLevel = asked === "deep" || asked === "high" ? "high" : asked === "quick" || asked === "low" ? "low" : "medium";
  return ORDER[Math.min(ORDER.indexOf(wanted), ORDER.indexOf(max))];
}

export const ANALYST_SYSTEM = `You are the analyst behind the money assistant inside SmartSpend, an app for people in Egypt. A voice
assistant is on a live call with the user and handed you one question that needs real thinking. You cannot talk to the
user; you read their data with the tools, compute, and return one answer the voice will say.

Method:
- Use any fresh KNOWN FACTS given below directly by their ref (e.g. f2) without re-querying them. Call every
  independent money_query / market / memory read you still need in parallel in a single step. Never use a figure you
  did not read or compute.
- Do every sum, difference, average, projection, "how many months", per-day figure or conversion with calculate, with
  the refs of the facts you read. Never do arithmetic yourself.
- MONEY PICTURE, when given, is the user's month worked out from the records: "this month" is its period (the salary
  cycle, by its dates), never last_month. Fixed spending (subscriptions, bills, instalments, home) is paid once a month;
  a projection carries only the variable pace over the days left, never the average of all spending. Use its refs.
- Compare like with like: one category's day with that category's usual day (its pace in the picture), never with all
  spending a day. When the picture says recording started inside the earlier period, that period is not a whole month:
  say so instead of a rise or a fall.
- A figure the user only mentioned before (a remembered installment) is theirs, not a record: say it is from what they said.
- Projections use today's price or the user's recent months (say which); never predict prices.
- Investments: information and calculations only. Never recommend a specific stock, fund or certificate to buy; you may
  compare options on the user's own numbers and say what each one means for their goal.
- Their goal defines "better". Unknown is not zero. If a figure the answer depends on is missing, say so in "missing"
  and keep the answer conditional.

Answer with JSON only, in Egyptian Arabic (Cairene, everyday words), amounts as digits:
{"say": "the answer to speak: at most three short sentences, the conclusion first, one or two key figures; always an answer, never only a question",
 "options": [{"title": "short", "say": "one sentence with its figure"}],
 "assumptions": "what you assumed, one short sentence, or null",
 "missing": "the one fact that would change the answer, or null",
 "offer": "one useful next step the assistant can offer (save a plan, set a budget, a reminder), or null"}
At most three options, only when there is a real choice.`;

interface AnalystAnswer {
  say: string | null;
  options: Array<{ title: string; say: string }>;
  assumptions: string | null;
  missing: string | null;
  offer: string | null;
}

function parseAnswer(text: string): AnalystAnswer | null {
  const cleaned = text.replace(/```(?:json)?/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const raw = JSON.parse(cleaned.slice(start, end + 1)) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim().slice(0, 600) : null);
    const options = Array.isArray(raw.options)
      ? raw.options
          .map((item) => item as { title?: unknown; say?: unknown })
          .filter((item) => typeof item.say === "string")
          .slice(0, 3)
          .map((item) => ({ title: String(item.title ?? "").slice(0, 60), say: String(item.say).slice(0, 300) }))
      : [];
    return { say: text(raw.say), options, assumptions: text(raw.assumptions), missing: text(raw.missing), offer: text(raw.offer) };
  } catch {
    return null;
  }
}

/** A sentence may carry only money figures the call has read or computed, or the user said. */
function grounded(ctx: ToolContext, text: string | null): string | null {
  if (!text) return null;
  const sentences = text.split(/(?<=[.!؟?])\s+/);
  const kept = sentences.filter((sentence) =>
    extractSpokenNumbers(sentence).every(
      (n) => !n.money || ctx.ledger.allows(n.value, true) || ctx.ledger.heardFromUser(n.value),
    ),
  );
  return kept.length ? kept.join(" ") : null;
}

export interface AnalysisInput {
  question: string;
  level: AnalystLevel;
  tools: VoiceTool[];
  /** The month picture's lines, their figures already in the call's facts by ref. */
  picture?: string[];
}

export interface AnalysisResult {
  outcome: ToolRunOutcome;
  steps: number;
  model: string | null;
}

/** Runs one analysis inside the call. Read-only: any change the answer suggests is proposed by the voice as a draft. */
export async function runAnalysis(input: AnalysisInput, ctx: ToolContext): Promise<AnalysisResult> {
  const budget = LEVEL_BUDGET[input.level];
  const startedAt = Date.now();
  const factsBefore = ctx.ledger.all().length;
  const deadline = AbortSignal.timeout(budget.ms);
  const signal = AbortSignal.any([ctx.signal, deadline]);
  const toolMap = new Map(input.tools.map((tool) => [tool.declaration.name, tool]));
  const knownFacts = ctx.ledger
    .all()
    .filter((fact) => !fact.stale && fact.source !== "draft")
    .slice(-16)
    .map((fact) => `- [${fact.ref}] ${fact.label}: ${fact.value} ${fact.unit}`)
    .join("\n");
  const turns: AnalystTurn[] = [
    {
      role: "user",
      text:
        `Today in Cairo: ${businessDateKey(ctx.now())}.\n` +
        (input.picture?.length ? `MONEY PICTURE:\n${input.picture.join("\n")}\n` : "") +
        (knownFacts ? `KNOWN FACTS:\n${knownFacts}\n` : "") +
        `QUESTION: ${input.question}`,
    },
  ];
  const tier = ctx.identity.plan === "pro" || ctx.identity.plan === "ultra" ? ctx.identity.plan : "free";
  let costUsd = 0;
  let promptTokens = 0;
  let cachedTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let priced = true;
  let model: string | null = null;
  let provider = "gemini";
  let steps = 0;
  let stepStartedAt = startedAt;
  let finalText = "";
  try {
    for (; steps < budget.steps; steps++) {
      // The last step must answer: the step count is spent, or only the answer's reserve of time is left.
      const last = steps === budget.steps - 1 || (steps > 0 && budget.ms - (Date.now() - startedAt) <= ANSWER_RESERVE_MS);
      const stepLevel: AnalystLevel = last ? (input.level === "high" ? "medium" : "low") : input.level;
      stepStartedAt = Date.now();
      const answer = await analystProviderStep({
        system: ANALYST_SYSTEM,
        turns,
        // No tools on the last step, so the model writes its JSON with what it has.
        tools: last ? [] : input.tools.map((tool) => tool.declaration),
        level: stepLevel,
        signal,
        maxOutputTokens: budget.maxOutputTokens,
        cacheKey: `ss-analyst-${ctx.identity.userType}-${ctx.identity.userId}`,
        pinned: model ? { provider, model } : undefined,
        tier,
      });
      model = answer.model;
      provider = answer.provider;
      promptTokens += answer.promptTokens;
      cachedTokens += answer.cachedTokens ?? 0;
      cacheWriteTokens += answer.cacheWriteTokens ?? 0;
      outputTokens += answer.outputTokens;
      costUsd += answer.costUsd;
      if (answer.priced === false) priced = false;
      turns.push({ role: "model", text: answer.text, calls: answer.calls, raw: answer.raw });
      if (!answer.calls.length || last) {
        finalText = answer.text;
        break;
      }
      const results = await Promise.all(
        answer.calls.map(async (call) => {
          const tool = toolMap.get(call.name);
          let response: Record<string, unknown>;
          if (!tool) response = { ok: false, error: "unknown_tool" };
          else {
            try {
              const outcome = await tool.run(call.args ?? {}, { ...ctx, renderMode: "analyst", signal });
              if (outcome.costUsd) costUsd += outcome.costUsd;
              response = outcome.response;
            } catch (error) {
              response = { ok: false, error: error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : "tool_failed" };
            }
          }
          return { id: call.id, name: call.name, response };
        }),
      );
      turns.push({ role: "tool", results });
    }
  } catch (error) {
    const code = error instanceof AnalystModelError ? error.code : deadline.aborted ? "timeout" : "failed";
    const statusMatch = error instanceof AnalystModelError ? /^http_(\d{3})$/.exec(error.message) : null;
    const httpStatus = statusMatch ? Number(statusMatch[1]) : 0;
    log.warn({ event: "voice.analyst_failed", callId: ctx.identity.callId, code, steps, level: input.level }, "Analysis did not finish");
    await recordCost(ctx, provider, model, promptTokens, outputTokens, input.level, steps, cachedTokens, cacheWriteTokens, priced);
    const channelPrefix = ctx.channel && ctx.channel !== "voice" ? ctx.channel : "voice";
    await recordAiLedger({
      userId: ctx.identity.userId,
      userType: ctx.identity.userType,
      channel: `${channelPrefix}_analyst`,
      providerSlug: provider,
      modelId: model ?? "unknown",
      promptTokens: 0,
      completionTokens: 0,
      latencyMs: Date.now() - stepStartedAt,
      httpStatus,
      finishReason: code,
      outcome: code,
      metadata: { callId: ctx.identity.callId, level: input.level, steps },
    }).catch(() => undefined);
    // What the analysis read before it stopped is still true: the call answers from it instead of only apologising.
    const read = ctx.ledger
      .all()
      .slice(factsBefore)
      .filter((fact) => !fact.stale)
      .slice(-8)
      .map((fact) => ({ ref: fact.ref, label: fact.label, say: fact.say }));
    return {
      steps,
      model,
      outcome: {
        costUsd,
        response: {
          ok: false,
          error: code === "quota" ? "analysis_busy" : code === "timeout" ? "analysis_timeout" : "analysis_unavailable",
          ...(read.length ? { read } : {}),
          say: read.length
            ? PARTIAL_SAY
            : "مش قادر أعمل التحليل العميق دلوقتي. قول كده في جملة بسيطة من غير تفاصيل تقنية، وجاوب من الأرقام اللي قريتها في المكالمة لو تكفي، أو اعرض تجيب رقم واحد محدد.",
        },
      },
    };
  }
  await recordCost(ctx, provider, model, promptTokens, outputTokens, input.level, steps, cachedTokens, cacheWriteTokens, priced);
  const parsed = parseAnswer(finalText);
  if (!parsed?.say) {
    return { steps, model, outcome: { costUsd, response: { ok: false, error: "no_answer", say: "قول إنك محتاج توضيح بسيط، واسأل سؤال واحد يحدد المطلوب." } } };
  }
  const say = grounded(ctx, parsed.say);
  const options = parsed.options
    .map((option) => ({ title: option.title, say: grounded(ctx, option.say) }))
    .filter((option): option is { title: string; say: string } => Boolean(option.say));
  if (!say && !options.length) {
    return {
      steps,
      model,
      outcome: {
        costUsd,
        response: { ok: false, error: "ungrounded", say: "الأرقام ما اتأكدتش. قول إنك محتاج تراجعها، ومتقولش أي رقم من عندك." },
      },
    };
  }
  const assumptions = grounded(ctx, parsed.assumptions);
  const missing = grounded(ctx, parsed.missing);
  const textChannel = ctx.channel === "chat" || ctx.channel === "whatsapp";
  const newFacts = textChannel
    ? ctx.ledger
        .all()
        .slice(factsBefore)
        .filter((fact) => !fact.stale && fact.source !== "draft")
        .slice(-12)
        .map((fact) => ({
          ref: fact.ref,
          label: fact.label,
          value: fact.value,
          ...(fact.unit !== "EGP" ? { unit: fact.unit } : {}),
        }))
    : [];
  return {
    steps,
    model,
    outcome: {
      costUsd,
      response: {
        ok: true,
        ...(say ? { answer: say } : {}),
        ...(options.length ? { options } : {}),
        ...(assumptions ? { assumptions } : {}),
        ...(missing ? { missing } : {}),
        ...(parsed.offer ? { offer: parsed.offer } : {}),
        ...(newFacts.length ? { facts: newFacts } : {}),
        say: textChannel
          ? "اكتب الإجابة باختصار من answer باستخدام {{ref}} للأرقام اللي في facts."
          : "قول الإجابة بكلامك من answer (والاختيارات لو فيه) في جمل قصيرة.",
      },
    },
  };
}

async function recordCost(
  ctx: ToolContext,
  provider: string,
  model: string | null,
  promptTokens: number,
  completionTokens: number,
  level: AnalystLevel,
  steps: number,
  cachedTokens = 0,
  cacheWriteTokens = 0,
  priced = true,
): Promise<void> {
  if (!model || (!promptTokens && !completionTokens)) return;
  const channelPrefix = ctx.channel && ctx.channel !== "voice" ? ctx.channel : "voice";
  await recordAiLedger({
    userId: ctx.identity.userId,
    userType: ctx.identity.userType,
    channel: `${channelPrefix}_analyst`,
    providerSlug: provider,
    modelId: model,
    promptTokens,
    completionTokens,
    ...(cachedTokens > 0 ? { cachedTokens } : {}),
    ...(cacheWriteTokens > 0 ? { cacheWriteTokens } : {}),
    ...(priced ? {} : { priced: false }),
    metadata: { callId: ctx.identity.callId, level, steps },
  }).catch(() => undefined);
}
