/**
 * app_help: how to do something in the app, from the approved guide only (`api/services/site-guide/knowledge-base.ts`,
 * checked against the phone app's screens by its test). The model names the topic from the list in the declaration;
 * a free question falls back to the guide's search. When nothing fits, the answer says so instead of letting the
 * model invent steps.
 */
import { searchSiteGuide } from "../../../site-guide";
import { SITE_GUIDE_CHUNKS } from "../../../site-guide/knowledge-base";
import type { SiteGuideChunk } from "../../../site-guide/types";
import { str, type ToolContext, type VoiceTool } from "./types";

/** What the assistant can and cannot do, so it never promises a missing feature. */
const CAN = ["يجاوب بأرقام من الدفتر", "يسجل مصروف أو دخل", "يعمل هدف أو ميزانية أو محفظة بعد موافقتك", "يفتكر ويدوّر في كلامكم القديم", "يشرح استخدام التطبيق"];
const CANNOT = ["تحويل فلوس أو دفع", "تذكير أو منبّه في ميعاد", "ربط البنك بنفسه", "مسح عمليات قديمة (بتتمسح من تفاصيل العملية في التطبيق)"];
/** The coach also keeps plans, reminders inside the app and commitments (api/services/voice/brain/tools/coach.ts). */
const COACH_CAN = [...CAN, "يحفظ خطة اتفقتوا عليها بموافقتك", "يظبط تذكير جوه التطبيق بموافقتك", "يسجل التزاماتك ودخلك الجاي بمواعيدها"];
const COACH_CANNOT = ["تحويل فلوس أو دفع", "رسايل أو تذكير برّه التطبيق (واتساب أو SMS)", "ربط البنك بنفسه", "مسح عمليات قديمة (بتتمسح من تفاصيل العملية في التطبيق)"];

/** Topic ids the model may name; the guide's own ids, so a new topic is offered as soon as it is written. */
export const APP_HELP_TOPICS = SITE_GUIDE_CHUNKS.map((chunk) => chunk.id);

/** Screens that only lead to others («المزيد», «الإعدادات»): a guide card opens the screen they lead to. */
const MENUS = new Set(["/more", "/more/settings"]);

/** The screen a guide card opens: the topic's first screen with a route of its own, past the menus that lead to it. */
export function topicRoute(chunk: Pick<SiteGuideChunk, "screens" | "open">): string | undefined {
  if (chunk.open) return chunk.open;
  const routes = chunk.screens.map((screen) => screen.route).filter((route): route is string => Boolean(route) && !route!.includes(":"));
  return routes.find((route) => !MENUS.has(route)) ?? routes[0];
}

function answer(chunk: SiteGuideChunk, cannot: string[]) {
  return {
    response: { ok: true, found: true, topic: chunk.title, steps: chunk.steps.slice(0, 5), cannot },
    card: { kind: "guide" as const, title: chunk.title, steps: chunk.steps.slice(0, 6), route: topicRoute(chunk) },
  };
}

async function run(args: Record<string, unknown>, ctx: ToolContext) {
  const can = ctx.coach ? COACH_CAN : CAN;
  const cannot = ctx.coach ? COACH_CANNOT : CANNOT;
  const topic = str(args.topic, 80);
  const chosen = topic ? SITE_GUIDE_CHUNKS.find((chunk) => chunk.id === topic) : undefined;
  if (chosen) return answer(chosen, cannot);
  const question = str(args.question, 200) ?? topic ?? "";
  const best = question ? searchSiteGuide(question, 2).chunks[0] : undefined;
  // Real questions score 0.3 and up; unrelated ones stay near 0.1 (the guide never returns nothing on its own).
  if (!best || best.score < 0.25) {
    return {
      response: {
        ok: true,
        found: false,
        can,
        cannot,
        say: "الدليل مافيهوش ده. قول كده بصراحة، ولو ينفع قول أقرب حاجة تقدر تعملها.",
      },
    };
  }
  return answer(best, cannot);
}

/**
 * The call's app_help: a free question searched in the guide. The topic list is left out of the call's declaration,
 * which is billed again on every spoken turn (declarations.test.ts keeps it small).
 */
export const appHelpTool: VoiceTool = {
  declaration: {
    name: "app_help",
    description: "How to use the app (recording, wallets, budgets, commitments, bank messages, settings...). Describe only the steps it returns.",
    parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  },
  run,
};

/** Text channels' app_help: the model names the guide topic itself, so the steps never depend on word matching. */
export const appHelpTopicTool: VoiceTool = {
  declaration: {
    name: "app_help",
    description:
      "How to do something in the app. Pick the topic that fits; describe only the steps it returns, with the screen " +
      "names exactly as given.",
    parameters: {
      type: "object",
      properties: {
        topic: { type: "string", enum: APP_HELP_TOPICS },
        question: { type: "string", description: "The user's question, when no topic fits" },
      },
    },
  },
  run,
};
