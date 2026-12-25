/**
 * Accounts and answers the suggestions' tests are written against: only what the code reads, no database. Test support:
 * nothing that runs imports it.
 */
import { buildMoneyPicture, type MoneyPictureInput } from "../../finance-semantic-layer/money-picture";
import type { AgentBlock } from "../../../../contracts/agent-blocks";
import type { StarterContext, StarterEntry } from "./context";
import type { StarterMatch } from "./pick";
import type { RunTool } from "./prepare";
import { CUTTABLE } from "./words";

export const TODAY = "2026-12-22";

export function entry(category: string, amount: number, label: string = category, day = "2026-12-16", fromBank = false): StarterEntry {
  return { day, amount, category, label, fromBank };
}

/** A salaried account on the 17th day of its cycle, spending faster than it earns. */
export const RICH_ENTRIES: StarterEntry[] = [
  entry("food", 1600, "لحمة"),
  entry("food", 765, "فراخ"),
  entry("food", 2000, "كارفور"),
  entry("food", 400, "مطعم"),
  entry("transport", 300, "أوبر"),
  entry("transport", 200, "أوبر"),
  entry("shopping", 500, "هدوم"),
  entry("bills", 3000, "كهربا"),
  entry("subscriptions", 700, "اشتراك كلاود", "2026-12-16"),
  entry("subscriptions", 700, "ANTHROPIC* CLAUDE SUB", "2026-12-16", true),
  entry("subscriptions", 110, "Shahid"),
];

interface Shape {
  entries?: StarterEntry[];
  before?: StarterEntry[];
  income?: number;
  elapsed?: number;
  total?: number;
  salaryCycle?: boolean;
  due?: MoneyPictureInput["dueTillPayday"];
  goals?: MoneyPictureInput["goals"];
  previousSpent?: number;
  firstRecordedDay?: string;
  totalEntries?: number;
  budgets?: string[];
  bank?: boolean;
  repeated?: MoneyPictureInput["repeatedCharges"];
}

const NAMES: Record<string, string> = { food: "أكل وشرب", transport: "مواصلات", shopping: "تسوق", bills: "فواتير", subscriptions: "اشتراكات" };

export function context(shape: Shape = {}): StarterContext {
  const entries = shape.entries ?? RICH_ENTRIES;
  const spent = entries.reduce((sum, item) => sum + item.amount, 0);
  const picture = buildMoneyPicture({
    today: TODAY,
    period: {
      start: "2026-12-06",
      end: "2027-01-05",
      daysElapsed: shape.elapsed ?? 17,
      daysTotal: shape.total ?? 31,
      isSalaryCycle: shape.salaryCycle ?? true,
      salaryDay: shape.salaryCycle === false ? 1 : 6,
    },
    income: { recorded: shape.income ?? 25_000, expected: null },
    totalExpense: spent,
    purchases: entries,
    earlierPurchases: shape.before ?? [],
    categories: entries.map((item) => ({ name: NAMES[item.category] ?? item.category, amount: item.amount })),
    dueTillPayday: shape.due ?? [],
    dueNextCycle: 0,
    wallets: [],
    goals: shape.goals ?? [],
    repeatedCharges: shape.repeated ?? [],
    previous: { start: "2026-11-06", totalExpense: shape.previousSpent ?? 0 },
    firstRecordedDay: shape.firstRecordedDay ?? "2026-10-01",
  });
  return {
    user: { userId: 1, userType: "local" },
    today: TODAY,
    picture,
    firstName: "محمود",
    entries,
    before: shape.before ?? [],
    totalEntries: shape.totalEntries ?? entries.length,
    budgetCategories: shape.budgets ?? [],
    hasBankEntry: shape.bank ?? entries.some((item) => item.fromBank),
  };
}

export const rich = (shape: Shape = {}) =>
  context({
    due: [{ title: "فاتورة المية", amount: 500, day: "2026-12-25" }],
    goals: [{ title: "عربية", target: 2_000_000 }],
    repeated: [{ label: "اشتراك كلاود", amount: 700, count: 2, days: ["2026-12-16", "2026-12-16"] }],
    previousSpent: 9000,
    before: [entry("food", 3000, "كارفور", "2026-11-10"), entry("bills", 3000, "كهربا", "2026-11-08")],
    ...shape,
  });

const MARKET: Record<string, Array<Record<string, unknown>>> = {
  fx: [{ label: "الدولار الأمريكي: سعر البنك المركزي (بيع)", value: 50.35, meta: { side: "sell", who: "cbe" } }],
  gold: [{ label: "جرام الدهب عيار 21", value: 5800 }],
};

/** The agent's tools as the answers call them; `missing` names a market price that cannot be read. */
export const fakeTools =
  (missing?: "fx" | "gold"): RunTool =>
  async (name, args) => {
    if (name === "market") {
      const kind = String(args.kind);
      return kind === missing
        ? { response: { ok: false }, block: null }
        : { response: { ok: true, as_of: `${TODAY} 14:30`, facts: MARKET[kind] }, block: null };
    }
    if (name === "change_draft") {
      const block: AgentBlock = { kind: "draft", draftId: "d1", title: "ميزانية", items: [], status: "pending", expiresAt: `${TODAY}T23:00:00Z` };
      return { response: { ok: true }, block };
    }
    const steps = ["افتح «المزيد» وانزل لكارت «رسايل البنك».", "دوس «شغّل تسجيل رسايل البنك»."];
    return { response: { ok: true, steps }, block: { kind: "guide", title: "رسايل البنك", steps } };
  };

export interface Case {
  name: string;
  ctx: StarterContext;
  match: Omit<StarterMatch, "lang">;
  channel?: "whatsapp";
  missing?: "fx" | "gold";
}

const due = (...items: Array<[string, number, string]>) => items.map(([title, amount, day]) => ({ title, amount, day }));
const two = due(["فاتورة المية", 500, "2026-12-25"], ["Shahid", 110, "2027-01-02"]);
const typed = () => rich().entries.map((item) => ({ ...item, fromBank: false }));
const three = (id: string, labels: [string, string, string]) => labels.map((label, index) => entry(id, 300 + index * 100, label));

/** Every branch of every answer, by name. */
export function answerCases(): Case[] {
  const at = (
    id: StarterMatch["id"],
    name: string,
    ctx: StarterContext,
    extra: { amount?: number; category?: string; channel?: "whatsapp"; missing?: "fx" | "gold" } = {},
  ): Case => {
    const { channel, missing, ...match } = extra;
    return { name: `${id}: ${name}`, ctx, match: { id, ...match }, channel, missing };
  };
  const expected = rich({ income: 14_000 });
  expected.picture = { ...expected.picture!, incomeSource: "expected", incomeRecorded: 0 };
  const waiting = rich({ income: 14_000 });
  waiting.picture = { ...waiting.picture!, incomeSource: "expected", incomeRecorded: 300 };
  const phone = [...Array.from({ length: 10 }, () => entry("food", 110, "سوبر ماركت")), entry("shopping", 8000, "موبايل", "2026-12-07")];
  const bought = context({ entries: phone, income: 12_000 });
  const firstDays = [entry("food", 3000, "كارفور"), entry("food", 2900, "سبينيز"), entry("transport", 100, "أوبر"), entry("transport", 120, "أوبر"), entry("food", 90, "فطار")];
  const quiet = { repeated: [], due: [] };
  const goal = (target: number) => [{ title: "عربية", target }];
  const fixedOnly = [entry("subscriptions", 1300, "اشتراك كلود"), entry("subscriptions", 110, "Shahid"), entry("bills", 700, "كهربا"), entry("bills", 90, "نت"), entry("bills", 200, "غاز")];
  const spread = ["food", "health", "education", "family_transactions", "miscellaneous"].map((id) => entry(id, 500));
  const uncut = [...three("health", ["دكتور", "دوا", "تحاليل"]), ...three("family_transactions", ["ماما", "بابا", "أختي"])];
  const travel = [...three("food", ["لحمة", "فراخ", "كارفور"]), ...three("transport", ["أوبر", "أوبر", "مترو"])];

  return [
    at("till_payday", "yes", rich({ income: 60_000 })),
    at("till_payday", "on the edge", rich({ income: 15_800 })),
    at("till_payday", "no, one cut is enough", rich({ income: 14_000 })),
    at("till_payday", "no, one cut is not enough", rich({ income: 12_000 })),
    at("till_payday", "no, what is due is not covered", rich({ income: 10_600 })),
    at("till_payday", "no, spent over the income", rich({ income: 9_000 })),
    at("till_payday", "expected income", expected),
    at("till_payday", "the salary is not in yet", waiting),
    at("till_payday", "one big purchase", bought),
    at("till_payday", "the first days", context({ entries: firstDays, income: 12_000, elapsed: 4 })),
    at("month_check", "the first days", context({ entries: firstDays, income: 12_000, elapsed: 4 })),
    at("month_check", "steady, a repeated charge", rich({ income: 60_000 })),
    at("month_check", "steady, something due", rich({ income: 60_000, repeated: [] })),
    at("month_check", "steady, the biggest part", rich({ income: 60_000, ...quiet })),
    at("month_check", "on the edge", rich({ income: 16_000 })),
    at("month_check", "short", rich({ income: 12_000 })),
    at("month_check", "short, nothing a day", rich({ income: 9_000 })),
    at("month_check", "no income", rich({ income: 0, ...quiet })),
    at("month_check", "expected income", expected),
    at("per_day", "over the pace", rich({ income: 14_000 })),
    at("per_day", "on track", rich({ income: 60_000, due: [] })),
    at("per_day", "nothing free", rich({ income: 10_600 })),
    at("per_day", "overspent", rich({ income: 9_000 })),
    at("due_soon", "several, covered", rich({ income: 60_000, due: two })),
    at("due_soon", "several, not covered", rich({ income: 10_600, due: two })),
    at("due_soon", "several, no income", rich({ income: 0, due: two })),
    at("due_soon", "one, covered", rich({ income: 60_000 })),
    at("due_soon", "one, not covered", rich({ income: 10_600 })),
    at("due_soon", "covered but the month ends short", rich({ income: 14_000, due: two })),
    at("due_soon", "WhatsApp", rich({ income: 60_000, due: two }), { channel: "whatsapp" }),
    at("where_money", "one is fixed", rich()),
    at("where_money", "both can move", rich({ entries: travel })),
    at("where_money", "none can move", context({ entries: fixedOnly })),
    at("where_money", "the two biggest are under half", context({ entries: spread })),
    at("where_money", "nothing to cut and nothing fixed", context({ entries: uncut })),
    at("where_money", "WhatsApp", rich(), { channel: "whatsapp" }),
    ...Object.keys(CUTTABLE).map((id) =>
      at("cut_category", id, context({ entries: three(id, ["محل النور", "محل النور", "حاجة تانية"]) }), { category: id }),
    ),
    at("cut_category", "no place stands out", context({ entries: three("food", ["أكل وشرب", "أكل وشرب", "أكل وشرب"]) }), { category: "food" }),
    at("cut_category", "a budget exists", rich({ budgets: ["food"] }), { category: "food" }),
    at("repeated_charge", "typed and from the bank", rich()),
    at("repeated_charge", "the same day, both typed", { ...rich(), entries: typed() }),
    at(
      "repeated_charge",
      "three days",
      rich({
        entries: ["2026-12-07", "2026-12-12", "2026-12-18"].map((day) => entry("subscriptions", 700, "اشتراك كلاود", day)),
        repeated: [{ label: "اشتراك كلاود", amount: 700, count: 3, days: [] }],
      }),
    ),
    at("compare", "more, within the income", rich({ income: 60_000 })),
    at("compare", "more, and the month ends short", rich({ income: 12_000 })),
    at("compare", "less", rich({ income: 60_000, before: [entry("food", 9000), entry("bills", 5000)] })),
    at("compare", "about the same", rich({ before: rich().entries })),
    at("compare", "up from nothing", rich({ income: 0, before: [entry("bills", 3000)] })),
    at("subscriptions", "one recorded twice", rich()),
    at("subscriptions", "the same amount, both typed", { ...rich(), entries: typed() }),
    at("subscriptions", "nothing repeated", rich({ repeated: [] })),
    at("subscriptions", "WhatsApp", rich(), { channel: "whatsapp" }),
    at("goal_pace", "reachable", rich({ income: 60_000, goals: goal(100_000) })),
    at("goal_pace", "far", rich({ income: 20_000 })),
    at("goal_pace", "nothing left to save", rich({ income: 14_000 })),
    at("goal_pace", "no income", rich({ income: 0 })),
    at("split_salary", "three parts", rich({ elapsed: 3 })),
    at("split_salary", "nothing fixed", context({ elapsed: 3, entries: [entry("food", 400)] })),
    at("split_salary", "a salary they name", context({ entries: [], income: 0 }), { amount: 8000 }),
    at("split_salary", "the fixed costs take it all", rich({ elapsed: 3, income: 4_000 })),
    at("save_amount", "one category", rich({ income: 60_000 })),
    at("save_amount", "two categories", rich({ income: 60_000 }), { amount: 2000 }),
    at("save_amount", "a big ask", rich({ income: 60_000 }), { amount: 5000 }),
    at("save_amount", "the month is short", rich({ income: 14_000 })),
    at("save_amount", "far short", rich({ income: 9_000 })),
    at("save_amount", "a budget exists", rich({ income: 60_000, budgets: ["food"] })),
    at("category_budget", "drafted", rich()),
    at("what_can_you_do", "an empty account", context({ entries: [], income: 0 })),
    at("what_can_you_do", "a full one", rich()),
    at("how_to_record", "any", context({ entries: [], income: 0 })),
    at("start_saving", "income known", context({ entries: [] })),
    at("start_saving", "no income", context({ entries: [], income: 0 })),
    at("gold_dollar", "both", rich()),
    at("gold_dollar", "no gold", rich(), { missing: "gold" }),
    at("gold_dollar", "no dollar", rich(), { missing: "fx" }),
    at("bank_messages", "app", context({ entries: [entry("food", 5)] })),
    at("bank_messages", "WhatsApp", context({ entries: [entry("food", 5)] }), { channel: "whatsapp" }),
  ];
}
