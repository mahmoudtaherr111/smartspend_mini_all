/** What every written answer is made of: its shape, and the words and sums more than one of them says. */
import type { AgentBlock } from "../../../../../contracts/agent-blocks";
import type { AppLanguage } from "../../../../../contracts/app-language";
import { arabicDisplayName } from "../../../../lib/category-registry";
import type { ToolContext } from "../../../voice/brain/tools/types";
import { everyday, grouped, monthPace } from "../catalog";
import type { StarterContext } from "../context";
import type { Figures } from "../figures";
import type { StarterMatch } from "../pick";
import type { RunTool } from "../prepare";
import { CUTTABLE, englishCategory, theCategory } from "../words";

export interface Answering {
  ctx: StarterContext;
  lang: AppLanguage;
  match: StarterMatch;
  figures: Figures;
  channel: ToolContext["channel"];
  runTool: RunTool;
  /** The sentence in the answer's language. */
  t(ar: string, en: string): string;
}

export interface Answer {
  verdict: string;
  /** Lines kept under the verdict: WhatsApp's stand-in for the card. */
  lines?: string[];
  rest: string[];
  /** A list after the sentences. */
  after?: string[];
  blocks?: AgentBlock[];
}

export const toStep = (value: number, step: number) => Math.round(value / step) * step;
export const share = (part: number, all: number) => (all > 0 ? (part / all) * 100 : 0);
export const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export const category = (a: Answering, id: string) => a.t(theCategory(id), englishCategory(id));

/** «القبض» or «آخر الشهر». */
export function until(a: Answering): string {
  return a.ctx.picture!.period.isSalaryCycle ? a.t("القبض", "payday") : a.t("آخر الشهر", "the end of the month");
}


/** Said when the answer rests on the salary in the profile. */
export function expectedIncome(a: Answering): string {
  const picture = a.ctx.picture!;
  if (picture.incomeSource !== "expected") return "";
  const income = a.figures.say("مرتبك المتوقع", picture.income);
  if (picture.incomeRecorded > 0) {
    return a.t(
      `حسبتها على مرتبك المتوقع (${income})، لأن المرتب لسه مش متسجل الشهر ده.`,
      `This uses your expected salary (${income}), because the salary isn't recorded yet this month.`,
    );
  }
  return a.t(
    `حسبتها على مرتبك المتوقع (${income})، لأن مفيش دخل متسجل الشهر ده.`,
    `This uses your expected salary (${income}), because no income is recorded this month.`,
  );
}

/** The verdict while too few days have passed: how the month will end is not guessed from them. */
export function tooEarly(a: Answering): string {
  const days = a.figures.say("أيام فاتت من الشهر", a.ctx.picture!.period.daysElapsed, "days");
  return a.t(`لسه بدري نحكم الشهر هيقفل إزاي: فات منه ${days} بس.`, `It's too early to say how the month will end: only ${days} in.`);
}

/** On WhatsApp there is no card: the first rows of it are said. */
export function cardLines(a: Answering, rows: Array<{ ar: string; en: string; value: number }>): string[] {
  if (a.channel !== "whatsapp") return [];
  return rows.slice(0, 4).map((row) => `• ${a.t(row.ar, row.en)}: ${a.figures.say(row.ar, row.value)}`);
}

/** The biggest category a person can do something about, by what they spend on it day by day. */
export function lever(ctx: StarterContext): { id: string; amount: number } | null {
  const top = grouped(everyday(ctx), (entry) => entry.category).find((group) => CUTTABLE[group.key]);
  return top ? { id: top.key, amount: top.amount } : null;
}

export const perDayOf = (ctx: StarterContext, amount: number) => amount / ctx.picture!.period.daysElapsed;

/** A budget a fifth under a month at this pace, to the nearest fifty. */
export const budgetLimit = (ctx: StarterContext, amount: number, part: number) => Math.max(50, toStep(monthPace(ctx, amount) * part, 50));

/** The offer of a budget that ends an answer about cutting a category, or a word about the one it has. */
export function budgetOffer(a: Answering, id: string, amount: number): string {
  const the = category(a, id);
  if (a.ctx.budgetCategories.includes(id)) {
    return a.t(
      `عندك ميزانية ${CUTTABLE[id].for}، فالخطوة إنك تمشي عليها.`,
      `You already have a budget for ${the}, so the step is to keep to it.`,
    );
  }
  const limit = budgetLimit(a.ctx, amount, 0.8);
  const label = `حد ميزانية ${arabicDisplayName(id)}`;
  if (a.lang === "en") return `Want me to set a budget of ${a.figures.say(label, limit, "EGP/month")} for ${the}?`;
  return `أعملك ميزانية ${CUTTABLE[id].for} بـ ${a.figures.n(label, limit, "EGP/month")} جنيه في الشهر؟`;
}
