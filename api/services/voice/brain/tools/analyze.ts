/**
 * analyze: hands a question that needs real thinking to the analyst (api/services/voice/analyst). The live model
 * stays fast; the analyst reads, computes and answers at the depth the question needs, within the plan's limit.
 */
import { addMoneyPictureFacts, getMoneyPicture } from "../../../finance-semantic-layer/money-picture";
import { chooseLevel, runAnalysis } from "../../analyst";
import type { ToolRunOutcome } from "../../gateway/call-session";
import { calculateTool } from "./calculate";
import { marketTool } from "./market";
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
  // The analyst starts from the month as the code works it out, so it never projects a month's bills over every day.
  const picture = await getMoneyPicture({ userId: ctx.identity.userId, userType: ctx.identity.userType }, ctx.now()).catch(() => null);
  const pictureLines = picture
    ? addMoneyPictureFacts(picture, ctx.ledger, (fact) => `${Math.round(fact.value * 100) / 100} ${fact.unit} [${fact.ref}]`)
    : undefined;
  const { outcome } = await runAnalysis(
    { question, level, tools: [moneyQueryCoach, calculateTool, readOnlyMemory, marketTool], picture: pictureLines },
    { ...ctx, coach: true },
  );
  return outcome;
}

const ANALYZE_PARAMETERS = {
  type: "object" as const,
  properties: {
    question: { type: "string", description: "Full question with every user detail and number" },
    depth: {
      type: "string",
      enum: ["quick", "normal", "deep"],
      description: "quick: 2-3 figures; normal: plan/what-if/comparison; deep: big decision across goals or investments",
    },
  },
  required: ["question", "depth"],
};

export const analyzeTool: VoiceTool = {
  declaration: {
    name: "analyze",
    description:
      "Deep analyst (reads records/market, computes): multi-step sum, comparison with reasons, plan, what-if, " +
      "affordability, or investment question. Not for a single figure. Takes seconds: say one short line first.",
    parameters: ANALYZE_PARAMETERS,
  },
  run,
};

/** Text channels' analyze: omits the voice-only filler instruction (the app/WhatsApp shows a live status). */
export const analyzeTextTool: VoiceTool = {
  declaration: {
    name: "analyze",
    description:
      "Deep analyst (reads records/market, computes): multi-step sum, comparison with reasons, plan, what-if, " +
      "affordability, or investment question. Not for a single figure.",
    parameters: ANALYZE_PARAMETERS,
  },
  run,
};
