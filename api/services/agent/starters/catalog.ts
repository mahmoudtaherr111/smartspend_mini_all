/**
 * Every question the chat may suggest: its words in both languages, when the records can answer it well, and how
 * much it matters today. Code decides all three, never a model. What is tapped is what is asked.
 */
import type { StarterIcon } from "../../../../contracts/chat-starters";
import type { AppLanguage } from "../../../../contracts/app-language";
import { canonicalCategoryId } from "../../../lib/category-registry";
import { addDays } from "../../coach/schedule";
import type { StarterContext, StarterEntry } from "./context";
import { CUTTABLE, timesWord } from "./words";

export type StarterKind = "status" | "insight" | "plan" | "basics";

export interface Starter {
  id: StarterId;
  icon: StarterIcon;
  kind: StarterKind;
  text(ctx: StarterContext, lang: AppLanguage): string;
  /** At most 20 characters, for a WhatsApp button. */
  short(ctx: StarterContext, lang: AppLanguage): string;
  eligible(ctx: StarterContext): boolean;
  score(ctx: StarterContext): number;
}

export type StarterId =
  | "till_payday" | "month_check" | "per_day" | "due_soon"
  | "where_money" | "cut_category" | "repeated_charge" | "compare" | "subscriptions"
  | "goal_pace" | "split_salary" | "save_amount" | "category_budget"
  | "what_can_you_do" | "how_to_record" | "start_saving" | "gold_dollar" | "bank_messages";

export function totalOf(entries: StarterEntry[]): number {
  return Math.round(entries.reduce((sum, entry) => sum + entry.amount, 0) * 100) / 100;
}

/** Entries gathered under one name, the biggest total first. */
export function grouped(entries: StarterEntry[], by: (entry: StarterEntry) => string): Array<{ key: string; amount: number; count: number }> {
  const groups = new Map<string, StarterEntry[]>();
  for (const entry of entries) groups.set(by(entry), [...(groups.get(by(entry)) ?? []), entry]);
  return [...groups]
    .map(([key, items]) => ({ key, amount: totalOf(items), count: items.length }))
    .sort((a, b) => b.amount - a.amount || a.key.localeCompare(b.key));
}

/** The entries that show a pace: the picture's big one-off purchases are left out, each once. */
export function everyday(ctx: StarterContext): StarterEntry[] {
  const once = (ctx.picture?.oneOffs ?? []).map((item) => ({ category: canonicalCategoryId(item.category), amount: item.amount }));
  return ctx.entries.filter((entry) => {
    const at = once.findIndex((item) => item.category === entry.category && item.amount === entry.amount);
    if (at >= 0) once.splice(at, 1);
    return at < 0;
  });
}

/** What a category takes day by day, without its one-off purchases. */
export const everydayOf = (ctx: StarterContext, id: string) => totalOf(everyday(ctx).filter((entry) => entry.category === id));

/** The biggest category a person can do something about, when it is big enough to be worth a word. */
export function mainCategory(ctx: StarterContext): { id: string; amount: number; count: number } | null {
  const top = grouped(everyday(ctx), (entry) => entry.category).find((group) => CUTTABLE[group.key]);
  if (!ctx.picture || !top || top.count < 3 || top.amount < ctx.picture.variable * 0.15) return null;
  return { id: top.key, amount: top.amount, count: top.count };
}

export const cutText = (id: string, lang: AppLanguage) =>
  lang === "en" ? `How can I spend less on ${CUTTABLE[id].en}?` : `إزاي أقلل صرفي على ${CUTTABLE[id].the}؟`;

export const budgetText = (id: string, lang: AppLanguage) =>
  lang === "en" ? `Set a budget for ${CUTTABLE[id].en}` : `اعملي ميزانية ${CUTTABLE[id].for}`;

export function saveText(amount: number, lang: AppLanguage): string {
  const figure = amount.toLocaleString("en-US");
  return lang === "en" ? `I want to save ${figure} a month. Where do I start?` : `عايز أوفر ${figure} في الشهر، أبدأ منين؟`;
}

/** A category's amount over a whole cycle at this pace; the first days of a cycle are not stretched over a month. */
export function monthPace(ctx: StarterContext, amount: number): number {
  const period = ctx.picture!.period;
  return (amount / Math.max(7, period.daysElapsed)) * period.daysTotal;
}

export function repeatedCharge(ctx: StarterContext): { label: string; amount: number; entries: StarterEntry[] } | null {
  for (const charge of [...(ctx.picture?.repeatedCharges ?? [])].sort((a, b) => b.amount - a.amount)) {
    const entries = ctx.entries
      .filter((entry) => entry.category === "subscriptions" && entry.amount === charge.amount)
      .sort((a, b) => a.day.localeCompare(b.day));
    // The person's own wording names it better than the bank's.
    const label = entries.find((entry) => !entry.fromBank)?.label ?? entries[0]?.label ?? "";
    if (entries.length >= 2 && label.length <= 24) return { label, amount: charge.amount, entries };
  }
  return null;
}

export const subscriptionEntries = (ctx: StarterContext) => ctx.entries.filter((entry) => entry.category === "subscriptions");

const SAVE_STEPS = [250, 500, 1000, 1500, 2000, 3000, 5000];

/** About an eighth of a month's variable spending, as a round figure someone would say. */
export function savingTarget(ctx: StarterContext): number | null {
  const picture = ctx.picture;
  if (!picture) return null;
  const month = picture.variablePerDay * picture.period.daysTotal;
  if (month < 2000) return null;
  return SAVE_STEPS.reduce((best, step) => (Math.abs(step - month * 0.12) < Math.abs(best - month * 0.12) ? step : best));
}

/** The words name the payday when there is a salary cycle, and the end of the month when there is none. */
const salaried = (ctx: StarterContext) => Boolean(ctx.picture?.period.isSalaryCycle);
const hasIncome = (ctx: StarterContext) => Boolean(ctx.picture && ctx.picture.incomeSource !== "none");

type Words = (ctx: StarterContext) => [ar: string, en: string];
const say = (words: Words) => (ctx: StarterContext, lang: AppLanguage) => words(ctx)[lang === "en" ? 1 : 0];

function starter(
  id: StarterId,
  icon: StarterIcon,
  kind: StarterKind,
  text: Words,
  short: Words,
  eligible: (ctx: StarterContext) => boolean,
  score: number | ((ctx: StarterContext) => number),
): Starter {
  return { id, icon, kind, text: say(text), short: say(short), eligible, score: typeof score === "number" ? () => score : score };
}

export const STARTERS: Starter[] = [
  starter(
    "till_payday", "calendar", "status",
    (ctx) => (salaried(ctx) ? ["هكمّل لحد القبض؟", "Will I make it to payday?"] : ["هكمّل لآخر الشهر؟", "Will I make it to the end of the month?"]),
    (ctx) => (salaried(ctx) ? ["هكمّل للقبض؟", "Till payday?"] : ["هكمّل الشهر؟", "Till month end?"]),
    (ctx) => hasIncome(ctx) && ctx.entries.length >= 5 && ctx.picture!.period.daysElapsed >= 4 && ctx.picture!.period.daysLeft >= 1,
    (ctx) => (ctx.picture!.period.daysLeft <= 10 || (ctx.picture!.projectedLeft ?? 0) < 0 ? 85 : 55),
  ),
  starter(
    "month_check", "pulse", "status",
    () => ["وضعي إيه الشهر ده؟", "How am I doing this month?"],
    () => ["وضعي الشهر ده", "How am I doing?"],
    (ctx) => Boolean(ctx.picture) && ctx.entries.length >= 5,
    60,
  ),
  starter(
    "per_day", "wallet", "status",
    () => ["أقدر أصرف كام في اليوم؟", "How much can I spend a day?"],
    () => ["كام في اليوم؟", "Daily limit"],
    (ctx) => ctx.picture?.spendablePerDay != null && ctx.picture.period.daysLeft >= 2 && ctx.entries.length >= 3,
    50,
  ),
  starter(
    "due_soon", "due", "status",
    (ctx) => (salaried(ctx) ? ["إيه اللي عليا لحد القبض؟", "What do I owe before payday?"] : ["إيه اللي عليا لآخر الشهر؟", "What do I owe before the month ends?"]),
    () => ["إيه اللي عليا؟", "What I owe"],
    (ctx) => Boolean(ctx.picture?.dueItems.length),
    (ctx) => (ctx.picture!.dueItems.some((item) => item.day <= addDays(ctx.today, 7)) ? 80 : 40),
  ),
  starter(
    "where_money", "pie", "insight",
    () => ["فلوسي بتروح فين؟", "Where does my money go?"],
    () => ["فلوسي فين؟", "Where it goes"],
    (ctx) => Boolean(ctx.picture) && ctx.entries.length >= 5 && grouped(ctx.entries, (entry) => entry.category).length >= 2,
    60,
  ),
  starter(
    "cut_category", "trim", "insight",
    (ctx) => {
      const id = mainCategory(ctx)?.id ?? "food";
      return [cutText(id, "ar"), cutText(id, "en")];
    },
    () => ["أقلل صرفي", "Spend less"],
    (ctx) => mainCategory(ctx) !== null,
    58,
  ),
  starter(
    "repeated_charge", "repeat", "insight",
    (ctx) => {
      const charge = repeatedCharge(ctx);
      const label = charge?.label ?? "";
      const times = charge?.entries.length ?? 2;
      return [`ليه ${label} متسجل ${timesWord(times, "ar")}؟`, `Why is “${label}” recorded ${timesWord(times, "en")}?`];
    },
    () => ["متسجل مرتين؟", "Recorded twice?"],
    (ctx) => repeatedCharge(ctx) !== null,
    100,
  ),
  starter(
    "compare", "compare", "insight",
    () => ["صرفت أكتر من الشهر اللي فات؟", "Did I spend more than last month?"],
    () => ["مقارنة بالشهر", "Vs last month"],
    (ctx) => Boolean(ctx.picture) && !ctx.picture!.previousPartial && ctx.picture!.previousSpent > 0 && ctx.picture!.period.daysElapsed >= 3,
    (ctx) => {
      const before = totalOf(ctx.before);
      return before > 0 && Math.abs(ctx.picture!.spent - before) / before > 0.15 ? 70 : 55;
    },
  ),
  starter(
    "subscriptions", "subscription", "insight",
    () => ["بدفع كام في الاشتراكات؟", "What do I pay for subscriptions?"],
    () => ["اشتراكاتي", "Subscriptions"],
    (ctx) => Boolean(ctx.picture) && subscriptionEntries(ctx).length >= 2,
    45,
  ),
  starter(
    "goal_pace", "target", "plan",
    () => ["هوصل لهدفي امتى؟", "When will I reach my goal?"],
    () => ["هدفي امتى؟", "My goal"],
    (ctx) => Boolean(ctx.picture?.goals.some((goal) => goal.remaining > 0)),
    50,
  ),
  starter(
    "split_salary", "split", "plan",
    () => ["أقسّم مرتبي إزاي؟", "How should I split my salary?"],
    () => ["أقسّم مرتبي", "Split my salary"],
    (ctx) => hasIncome(ctx) && ctx.picture!.period.daysElapsed <= 5,
    90,
  ),
  starter(
    "save_amount", "save", "plan",
    (ctx) => [saveText(savingTarget(ctx) ?? 500, "ar"), saveText(savingTarget(ctx) ?? 500, "en")],
    () => ["عايز أوفر", "Save monthly"],
    (ctx) => ctx.entries.length >= 10 && savingTarget(ctx) !== null && grouped(ctx.entries, (entry) => entry.category).some((group) => CUTTABLE[group.key]),
    55,
  ),
  starter(
    "category_budget", "budget", "plan",
    (ctx) => {
      const id = mainCategory(ctx)?.id ?? "food";
      return [budgetText(id, "ar"), budgetText(id, "en")];
    },
    () => ["اعملي ميزانية", "Set a budget"],
    (ctx) => {
      const main = mainCategory(ctx);
      return main !== null && !ctx.budgetCategories.includes(main.id);
    },
    45,
  ),
  starter(
    "what_can_you_do", "spark", "basics",
    () => ["تقدر تساعدني في إيه؟", "What can you help me with?"],
    () => ["بتعمل إيه؟", "What you can do"],
    () => true,
    30,
  ),
  starter(
    "how_to_record", "record", "basics",
    () => ["أسجّل مصاريفي إزاي؟", "How do I record my spending?"],
    () => ["أسجّل إزاي؟", "How to record"],
    (ctx) => ctx.totalEntries < 5,
    40,
  ),
  starter(
    "start_saving", "save", "basics",
    () => ["إزاي أوفر من مرتبي؟", "How can I save from my salary?"],
    () => ["أوفر إزاي؟", "How to save"],
    (ctx) => ctx.entries.length < 5,
    20,
  ),
  starter(
    "gold_dollar", "market", "basics",
    () => ["الدولار والدهب بكام النهارده؟", "What are the dollar and gold prices today?"],
    () => ["الدولار والدهب", "Dollar and gold"],
    () => true,
    10,
  ),
  starter(
    "bank_messages", "bank", "basics",
    () => ["إزاي رسايل البنك تتسجل لوحدها؟", "How do bank messages record themselves?"],
    () => ["رسايل البنك", "Bank messages"],
    (ctx) => !ctx.hasBankEntry && ctx.totalEntries >= 1,
    25,
  ),
];

export function starterById(id: string): Starter | undefined {
  return STARTERS.find((item) => item.id === id);
}

/** A question someone asks is answered wherever it can be, also where the opening would not suggest it. */
const WHEN_ASKED: Partial<Record<StarterId, (ctx: StarterContext) => boolean>> = {
  split_salary: hasIncome,
  how_to_record: () => true,
  start_saving: () => true,
  bank_messages: () => true,
};

export function answersWhenAsked(id: StarterId, ctx: StarterContext): boolean {
  return (WHEN_ASKED[id] ?? starterById(id)?.eligible ?? (() => false))(ctx);
}
