/**
 * analyze: hands a question that needs real thinking to the analyst (api/services/voice/analyst). The live model
 * stays fast; the analyst reads, computes and answers at the depth the question needs, within the plan's limit.
 */
import { chooseLevel, runAnalysis } from "../../analyst";
import type { ToolRunOutcome } from "../../gateway/call-session";
import { calculateTool } from "./calculate";
import { memoryTool } from "./memory";
import { moneyQueryCoach } from "./money-query";
import { str, type ToolContext, type VoiceTool } from "./types";

/** The analyst only reads: memory is limited to searching and listing. */
const readOnlyMemory: VoiceTool = {
  declaration: {
    name: "memory",
    description: "Search what the user told Smart before (their plans, preferences, agreements) or list what is known.",
    parameters: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["search", "list"] },
        query: { type: "string", description: "Words to search for" },
      },
      required: ["op"],
    },
  },
  run: (args, ctx) => memoryTool.run({ ...args, op: args.op === "list" ? "list" : "search" }, ctx),
};

/** Extra tools the analyst can use when the call has them (the market service is added where it is wired). */
export const analystExtraTools: VoiceTool[] = [];

async function run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolRunOutcome> {
  const question = str(args.question, 800);
  if (!question) return { response: { ok: false, error: "missing_question" } };
  const allowance = ctx.analysis ?? { maxLevel: "medium" as const, perCall: 3, used: 0 };
  const level = chooseLevel(args.depth, allowance.maxLevel);
  if (!level) {
    return { response: { ok: false, error: "analysis_off", say: "التحليل العميق مش متاح في الباقة دي. جاوب من الأرقام اللي تقدر تقراها بنفسك." } };
  }
  if (allowance.used >= allowance.perCall) {
    return { response: { ok: false, error: "analysis_limit", say: "خلصت التحليلات المتاحة في المكالمة دي. جاوب باختصار من الأرقام اللي معاك." } };
  }
  allowance.used += 1;
  const { outcome } = await runAnalysis(
    { question, level, tools: [moneyQueryCoach, calculateTool, readOnlyMemory, ...analystExtraTools] },
    { ...ctx, coach: true },
  );
  return outcome;
}

export const analyzeTool: VoiceTool = {
  declaration: {
    name: "analyze",
    description:
      "Deep thinking on the user's money, done by an analyst that reads their records, market prices and computes. " +
      "Use it when answering needs several figures, a calculation in more than one step, a comparison with its reasons, " +
      "a plan, a what-if, an affordability judgement, or an investment question (gold, currency, certificates, stocks). " +
      "Not for a single figure (money_query) or chat. Say one short line first (\"ثانية أحسبهالك\"); it takes a few seconds.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "The full question with every detail and number the user gave" },
        depth: {
          type: "string",
          enum: ["quick", "normal", "deep"],
          description: "quick: two or three figures; normal: a plan, a what-if or a comparison; deep: a big decision across goals or investments",
        },
      },
      required: ["question", "depth"],
    },
  },
  run,
};
