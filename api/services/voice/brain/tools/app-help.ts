/**
 * app_help: how to do something in the app, from the approved site guide only. When the guide has nothing close,
 * the answer says so instead of letting the model invent steps.
 */
import { searchSiteGuide } from "../../../site-guide";
import { str, type ToolContext, type VoiceTool } from "./types";

/**
 * The phone app's screen for a guide topic, where that is certain (mobile/app/lib/src/routing/app_router.dart). The
 * call card's button opens it only when the router has the path, so the website's paths ("/wallets", "/dashboard")
 * this held before never showed a button. The monthly report has no single screen yet, so it gets none.
 */
const ROUTES: Partial<Record<string, string>> = {
  "expenses:bank_messages": "/record",
  "expenses:add": "/record",
  "card:link_visa": "/more/wallets",
  "wallet:add_wallet": "/more/wallets",
  "goals:create_goal": "/more/goals",
  // The coach's commitments, income to come and plan live on the calendar (coach.overview), not on /more/plan,
  // which is the subscription screen.
  "plans:coach_plan": "/calendar",
};

/** What the assistant can and cannot do in a call, so it never promises a missing feature. */
const CAN = ["يجاوب بأرقام من الدفتر", "يسجل مصروف أو دخل بعد موافقتك", "يعمل هدف أو ميزانية أو محفظة", "يفتكر ويدوّر في كلامكم القديم", "يشرح استخدام التطبيق"];
const CANNOT = ["تحويل فلوس أو دفع", "تذكير أو منبّه في ميعاد", "ربط البنك بنفسه", "مسح عمليات قديمة (بتتمسح من شاشة المصاريف)"];
/** The coach call also keeps plans, reminders inside the app and commitments (api/services/voice/brain/tools/coach.ts). */
const COACH_CAN = [...CAN, "يحفظ خطة اتفقتوا عليها بموافقتك", "يظبط تذكير جوه التطبيق بموافقتك", "يسجل التزاماتك ودخلك الجاي بمواعيدها"];
const COACH_CANNOT = ["تحويل فلوس أو دفع", "رسايل أو تذكير برّه التطبيق (واتساب أو SMS)", "ربط البنك بنفسه", "مسح عمليات قديمة (بتتمسح من شاشة المصاريف)"];

export const appHelpTool: VoiceTool = {
  declaration: {
    name: "app_help",
    description: "How to use the app (recording, wallets, goals, reports...). Describe only the steps it returns.",
    parameters: { type: "object", properties: { question: { type: "string" } }, required: ["question"] },
  },
  async run(args, ctx: ToolContext) {
    const can = ctx.coach ? COACH_CAN : CAN;
    const cannot = ctx.coach ? COACH_CANNOT : CANNOT;
    const question = str(args.question, 200) ?? "";
    const result = searchSiteGuide(question, 2);
    const best = result.chunks[0];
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
    return {
      response: { ok: true, found: true, topic: best.title, steps: best.steps.slice(0, 5), cannot },
      card: { kind: "guide", title: best.title, steps: best.steps.slice(0, 6), route: ROUTES[best.id] },
    };
  },
};
