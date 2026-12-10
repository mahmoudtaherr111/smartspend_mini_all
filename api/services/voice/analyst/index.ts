/**
 * The analyst: the call's deep thinking. The live session stays at MINIMAL (fast, reliable tool calls); a question
 * that needs several figures, a calculation in steps, a plan, a what-if or an investment comparison comes here. A
 * text model thinks at the level the question needs (low, medium, high; never above the plan's), reads the user's
 * records and computes with the call's own read-only tools, then answers in a strict shape. Every figure it reads or
 * computes lands in the call's fact ledger, so the live model may say it and the spoken-number check can verify it;
 * a sentence with a money figure that came from nowhere is dropped before the live model ever sees it.
 */
import { recordAiLedger } from "../../../lib/ai-ledger";
import { createLogger } from "../../../lib/log";
import { textModelCostUsd } from "../gateway/pricing";
import type { ToolRunOutcome } from "../gateway/call-session";
import { extractSpokenNumbers } from "../brain/validator";
import type { ToolContext, VoiceTool } from "../brain/tools/types";
import { analystStep, AnalystModelError, type AnalystLevel, type GeminiContent, type GeminiPart } from "./gemini";

const log = createLogger("voice-analyst");

/** Steps, time and output per level: the caller waits on the line, so each level has a hard deadline. */
export const LEVEL_BUDGET: Record<AnalystLevel, { steps: number; ms: number; maxOutputTokens: number }> = {
  low: { steps: 4, ms: 6_000, maxOutputTokens: 1_200 },
  medium: { steps: 6, ms: 10_000, maxOutputTokens: 2_000 },
  high: { steps: 9, ms: 16_000, maxOutputTokens: 3_000 },
};

const ORDER: AnalystLevel[] = ["low", "medium", "high"];

/** The depth the live model asked for, clamped to what the plan allows. */
export function chooseLevel(asked: unknown, max: "off" | AnalystLevel): AnalystLevel | null {
  if (max === "off") return null;
  const wanted: AnalystLevel = asked === "deep" || asked === "high" ? "high" : asked === "quick" || asked === "low" ? "low" : "medium";
  return ORDER[Math.min(ORDER.indexOf(wanted), ORDER.indexOf(max))];
}

export const ANALYST_SYSTEM = `You are the analyst behind Smart (سمارت), a money advisor inside SmartSpend, an app for people in Egypt. A voice
assistant is on a live call with the user and handed you one question that needs real thinking. You cannot talk to the
user; you read their data with the tools, compute, and return one answer the voice will say.

Method:
- Read every figure that bears on the question with money_query (one question per call; several calls are fine), and
  look up market prices or rates with market when the question involves gold, currencies, certificates or the stock
  market. Never use a figure you did not read or compute.
- Do every sum, difference, average, projection, "how many months", per-day figure or conversion with calculate, with
  the refs of the facts you read. Never do arithmetic yourself.
- Projections use today's price or the user's recent months (say which); never predict prices.
- Investments: information and calculations only. Never recommend a specific stock, fund or certificate to buy; you may
  compare options on the user's own numbers and say what each one means for their goal.
- Their goal defines "better". Unknown is not zero. If a figure the answer depends on is missing, say so in "missing"
  and keep the answer conditional.

Answer with JSON only, in Egyptian Arabic (Cairene, everyday words), amounts as digits:
{"say": "the answer to speak: at most three short sentences, the conclusion first, one or two key figures",
 "options": [{"title": "short", "say": "one sentence with its figure"}],
 "assumptions": "what you assumed, one short sentence, or null",
 "missing": "the one fact that would change the answer, or null",
 "offer": "one useful next step Smart can offer (save a plan, set a budget, a reminder), or null"}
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
}

export interface AnalysisResult {
  outcome: ToolRunOutcome;
  steps: number;
  model: string | null;
}

/** Runs one analysis inside the call. Read-only: any change the answer suggests is proposed by the voice as a draft. */
export async function runAnalysis(input: AnalysisInput, ctx: ToolContext): Promise<AnalysisResult> {
  const budget = LEVEL_BUDGET[input.level];
  const deadline = AbortSignal.timeout(budget.ms);
  const signal = AbortSignal.any([ctx.signal, deadline]);
  const toolMap = new Map(input.tools.map((tool) => [tool.declaration.name, tool]));
  const contents: GeminiContent[] = [
    {
      role: "user",
      parts: [{ text: `Today in Cairo: ${ctx.now().toISOString().slice(0, 10)}.\nQUESTION: ${input.question}` }],
    },
  ];
  let costUsd = 0;
  let promptTokens = 0;
  let outputTokens = 0;
  let model: string | null = null;
  let steps = 0;
  let finalText = "";
  try {
    for (; steps < budget.steps; steps++) {
      const last = steps === budget.steps - 1;
      const answer = await analystStep({
        system: ANALYST_SYSTEM,
        contents,
        // The last step must answer: no tools, so the model writes its JSON with what it has.
        tools: last ? [] : input.tools.map((tool) => tool.declaration),
        level: input.level,
        signal,
        maxOutputTokens: budget.maxOutputTokens,
        pinned: model ?? undefined,
      });
      model = answer.model;
      promptTokens += answer.promptTokens;
      outputTokens += answer.outputTokens + answer.thoughtTokens;
      costUsd += textModelCostUsd(answer.model, answer.promptTokens, answer.outputTokens + answer.thoughtTokens);
      const calls = answer.parts.filter((part) => part.functionCall);
      contents.push({ role: "model", parts: answer.parts });
      if (!calls.length) {
        finalText = answer.parts.filter((part) => part.text && !part.thought).map((part) => part.text).join("");
        break;
      }
      const responses: GeminiPart[] = await Promise.all(
        calls.map(async (part) => {
          const call = part.functionCall!;
          const tool = toolMap.get(call.name);
          let response: Record<string, unknown>;
          if (!tool) response = { ok: false, error: "unknown_tool" };
          else {
            try {
              const outcome = await tool.run(call.args ?? {}, { ...ctx, signal });
              if (outcome.costUsd) costUsd += outcome.costUsd;
              response = outcome.response;
            } catch (error) {
              response = { ok: false, error: error instanceof Error && /^[a-z_]+$/.test(error.message) ? error.message : "tool_failed" };
            }
          }
          return { functionResponse: { name: call.name, id: call.id, response } };
        }),
      );
      contents.push({ role: "user", parts: responses });
    }
  } catch (error) {
    const code = error instanceof AnalystModelError ? error.code : deadline.aborted ? "timeout" : "failed";
    log.warn({ event: "voice.analyst_failed", callId: ctx.identity.callId, code, steps, level: input.level }, "Analysis did not finish");
    await recordCost(ctx, model, promptTokens, outputTokens, costUsd, input.level, steps);
    return {
      steps,
      model,
      outcome: {
        costUsd,
        response: {
          ok: false,
          error: code === "quota" ? "analysis_busy" : code === "timeout" ? "analysis_timeout" : "analysis_unavailable",
          say:
            code === "timeout"
              ? "التحليل خد وقت أطول من المسموح. قول إنك هتديله إجابة مختصرة من اللي قريته، أو اقترح تقسم السؤال."
              : "مش قادر أعمل التحليل العميق دلوقتي. قول كده بوضوح، وجاوب من الأرقام اللي قريتها لو تكفي.",
        },
      },
    };
  }
  await recordCost(ctx, model, promptTokens, outputTokens, costUsd, input.level, steps);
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
  return {
    steps,
    model,
    outcome: {
      costUsd,
      response: {
        ok: true,
        level: input.level,
        answer: say,
        options,
        assumptions: grounded(ctx, parsed.assumptions),
        missing: grounded(ctx, parsed.missing),
        offer: parsed.offer,
        say: "قول الإجابة بكلامك من answer (والاختيارات لو فيه) في جمل قصيرة. لو فيه missing اسأل عنه. اعرض offer لو مناسب.",
      },
    },
  };
}

async function recordCost(
  ctx: ToolContext,
  model: string | null,
  promptTokens: number,
  completionTokens: number,
  costUsd: number,
  level: AnalystLevel,
  steps: number,
): Promise<void> {
  if (!model || (!promptTokens && !completionTokens)) return;
  await recordAiLedger({
    userId: ctx.identity.userId,
    userType: ctx.identity.userType,
    channel: "voice_analyst",
    providerSlug: "gemini",
    modelId: model,
    promptTokens,
    completionTokens,
    costUsd,
    metadata: { callId: ctx.identity.callId, level, steps },
  }).catch(() => undefined);
}
