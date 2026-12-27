/**
 * money_query: every figure the call may say about the user's money, from the finance semantic layer (Cairo
 * business days). Results are short — the facts with how to say them, what the data does not cover, and a card for
 * the screen — never raw rows, because every token of a result is billed again on each later turn.
 */
import type { VoiceFactCard } from "../../../../../contracts/voice-protocol";
import { businessDateKey } from "../../../../lib/app-time";
import {
  arabicDisplayName,
  canonicalCategoryId,
  CATEGORIES,
  comparableArabic,
} from "../../../../lib/category-registry";
import { contactAsked, contactKey, pickContact } from "../../../../lib/names/contact-name";
import { foldName, sameName } from "../../../../lib/names/name-key";
import {
  getCategoryInclusion,
  getCategoryTotal,
  getClassificationTrace,
  getFinanceBreakdown,
  getFinanceSummary,
  getFinanceTransactions,
  getGoalFeasibility,
  getGoalProgress,
  getPersonTotal,
  getTextSpendingTotal,
  getTransactionLookup,
  getWalletSummary,
  listPersonNames,
} from "../../../finance-semantic-layer/resolvers";
import { resolveFinancePeriod } from "../../../finance-semantic-layer/period-resolver";
import { arabicDay, firstRecordedDay, getMoneyPicture, repeatedChargeSay } from "../../../finance-semantic-layer/money-picture";
import { getFinanceCacheGen } from "../../../finance-semantic-layer/cache";
import type {
  FinanceContext,
  FinanceGranularity,
  FinancePeriodInput,
} from "../../../finance-semantic-layer/types";
import type { ToolRunOutcome } from "../../gateway/call-session";
import type { FactMetric, FactUnit } from "../facts";
import { spellPercent } from "../spoken";
import { extractSpokenNumbers } from "../validator";
import { readPendingBankMessages, readPendingQuestions, readStoredReport } from "./reports";
import { commitmentsAnswer, planAnswer } from "./coach";
import { isTextChannel, num, renderModeOf, str, type ToolContext, type VoiceTool } from "./types";

const METRICS = [
  "total",
  "breakdown",
  "compare",
  "drivers",
  "transactions",
  "why",
  "includes",
  "report",
  "feasibility",
  "balance",
  "budgets",
  "goals",
  "pending",
  "debts",
  "installments",
  "season",
  "picture",
] as const;
const SEASONS = [
  "ramadan",
  "eid_fitr",
  "eid_adha",
  "school",
  "summer",
] as const;
/** The coach call's follow-up reads (api/services/voice/brain/tools/coach.ts). */
const COACH_METRICS = ["commitments", "plan"] as const;
/** What a business's own ledger answers; balances, budgets, goals, debts and the rest are the person's. */
const BUSINESS_METRICS = [
  "total",
  "breakdown",
  "compare",
  "drivers",
  "transactions",
  "why",
  "includes",
] as const;
const PERIODS = [
  "today",
  "yesterday",
  "this_week",
  "this_month",
  "last_month",
  "salary_cycle",
  "last_90_days",
  "this_year",
  "last_year",
  "custom",
] as const;
type Period = (typeof PERIODS)[number];

const DAY_MS = 86_400_000;

function shiftKey(key: string, days: number): string {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function validKey(value: string | undefined): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  // "2026-02-30" passes the pattern but is no day: refused rather than rolled over into March.
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d ? value : undefined;
}

/**
 * Why a custom period cannot be read, or null when it can. A missing or malformed day used to fall back to today in
 * silence, so the model said today's figure as the period the user asked about.
 */
export function customPeriodProblem(args: Record<string, unknown>): string | null {
  const rawFrom = typeof args.from === "string" ? args.from.trim() : "";
  const rawTo = typeof args.to === "string" ? args.to.trim() : "";
  const from = validKey(rawFrom || undefined);
  if (!from) return "from";
  if (rawTo && !validKey(rawTo)) return "to";
  if (rawTo && rawTo < from) return "order";
  return null;
}

/** The period the model asked for, as the finance layer reads it, with an Arabic name for it. */
export function periodFor(
  period: Period,
  args: Record<string, unknown>,
  now: Date,
): { input: FinancePeriodInput; label: string } {
  const today = businessDateKey(now);
  const year = Number(today.slice(0, 4));
  switch (period) {
    case "today":
      return { input: { period: "today" }, label: "النهارده" };
    case "yesterday":
      return { input: { period: "yesterday" }, label: "امبارح" };
    case "this_week":
      return { input: { period: "current_week" }, label: "الأسبوع ده" };
    case "last_month":
      return { input: { period: "previous_month" }, label: "الشهر اللي فات" };
    case "salary_cycle":
      return { input: { period: "salary_cycle" }, label: "من يوم المرتب" };
    case "last_90_days":
      return {
        input: {
          period: "custom",
          startDate: shiftKey(today, -89),
          endDate: today,
        },
        label: "آخر تلات شهور",
      };
    case "this_year":
      return {
        input: { period: "custom", startDate: `${year}-01-01`, endDate: today },
        label: "السنة دي",
      };
    case "last_year":
      return {
        input: {
          period: "custom",
          startDate: `${year - 1}-01-01`,
          endDate: `${year - 1}-12-31`,
        },
        label: "السنة اللي فاتت",
      };
    case "custom": {
      const from = validKey(str(args.from)) ?? today;
      const to = validKey(str(args.to)) ?? from;
      return {
        input: { period: "custom", startDate: from, endDate: to },
        label: from === to ? `يوم ${from}` : `من ${from} لـ ${to}`,
      };
    }
    default:
      return { input: { period: "current_month" }, label: "الشهر ده" };
  }
}

/** The same stretch of time before: yesterday for today, the previous cycle's first N days for this one. */
export function comparableBefore(
  input: FinancePeriodInput,
  ctx: FinanceContext,
): { input: FinancePeriodInput; label: string } {
  const current = resolveFinancePeriod(input, ctx);
  if (input.period === "today")
    return { input: { period: "yesterday" }, label: "امبارح" };
  const startKey = businessDateKey(current.startDate);
  if (input.period === "previous_month") {
    const before = resolveFinancePeriod(
      {
        period: "custom",
        startDate: shiftKey(startKey, -1),
        endDate: shiftKey(startKey, -1),
      },
      ctx,
    );
    const month = resolveFinancePeriod(
      { period: "current_month" },
      { ...ctx, referenceDate: before.startDate },
    );
    return {
      input: {
        period: "custom",
        startDate: businessDateKey(month.startDate),
        endDate: businessDateKey(month.endDate),
      },
      label: "الشهر اللي قبله",
    };
  }
  const days = current.daysElapsed;
  if (input.period === "current_month" || input.period === "salary_cycle") {
    const previous = resolveFinancePeriod({ period: "previous_month" }, ctx);
    const prevStart = businessDateKey(previous.startDate);
    return {
      input: {
        period: "custom",
        startDate: prevStart,
        endDate: shiftKey(prevStart, days - 1),
      },
      label: `نفس الأيام من الشهر اللي فات (${days} يوم)`,
    };
  }
  // A week, a year so far or a custom range: the same number of days just before it.
  const span = input.period === "custom" ? current.daysTotal : days;
  return {
    input: {
      period: "custom",
      startDate: shiftKey(startKey, -span),
      endDate: shiftKey(startKey, -1),
    },
    label: "نفس المدة اللي قبلها",
  };
}

interface Built {
  facts: Array<{
    label: string;
    value: number;
    exact?: boolean;
    unit?: FactUnit;
    /** When the label alone would bind the wrong subject ("المصروف من ميزانية" is spending, not a budget). */
    metric?: FactMetric;
    /** Lightweight per-fact attributes (id, date, share, provider...) so no parallel array duplicates labels. */
    meta?: Record<string, unknown>;
  }>;
  extra?: Record<string, unknown>;
  coverage?: string;
  /** User-facing note shown on the UI card when `coverage` carries model-only instructions; null hides it on the card. */
  cardCoverage?: string | null;
  title: string;
}

/** Metrics that do not depend on the user's salary-cycle day — skip the profile DB read for them. */
const PERIOD_FREE_METRICS = new Set([
  "picture",
  "balance",
  "goals",
  "budgets",
  "debts",
  "installments",
  "pending",
  "season",
  "report",
]);

function recordPercentFact(
  ctx: ToolContext,
  id: string,
  label: string,
  percent: number,
  periodLabel: string,
): { ref: string; value: number; say: string } {
  const value = Math.round(percent);
  const say = spellPercent(value);
  const entry = ctx.ledger.add({
    id,
    label,
    value,
    unit: "percent",
    source: "ledger",
    period: periodLabel,
    say,
  });
  return { ref: entry.ref, value, say };
}

/**
 * The earlier period of a comparison began before anything was recorded: its total is part of a month, not a month.
 * Said so instead of "more" or "less" (a cycle started on the 22nd compared with a whole one read as +89%, 2026-12-17).
 */
async function partialBefore(
  finance: FinanceContext,
  before: FinancePeriodInput,
): Promise<{ since: string; model: string; card: string } | null> {
  if (finance.businessId) return null;
  const since = await firstRecordedDay(finance).catch(() => null);
  const start = businessDateKey(new Date(resolveFinancePeriod(before, finance).startDate));
  if (!since || since <= start) return null;
  return {
    since,
    model: `التسجيل بدأ يوم ${since}، يعني الفترة اللي قبلها مش متسجّلة كلها. المقارنة مش عادلة: قول كده بوضوح ومتقولش زاد أو قل بنسبة، وقول إن الأرقام قبل ${since} مش موجودة مش إنها صفر.`,
    card: `التسجيل بدأ ${arabicDay(since)}، فالفترة اللي قبلها مش كاملة.`,
  };
}

/** The words without their article, every word ("الأكل والشرب" is "اكل وشرب"), so a name is compared as it is said. */
function bareWords(text: string): string {
  return comparableArabic(text)
    .trim()
    .split(" ")
    .map((word) => word.replace(/^(و?)ال(?=\S{2})/, "$1"))
    .join(" ");
}

/**
 * True when the word is the category's own name ("أكل", "الأكل", "أكل والشرب" for أكل وشرب), not a shop or word that
 * leads to it.
 */
function namesCategory(word: string): boolean {
  const id = canonicalCategoryId(word);
  if (id === "uncategorized") return true;
  const own = bareWords(arabicDisplayName(id));
  const said = bareWords(word);
  return said.length > 0 && own.includes(said);
}

/** Never a reason to skip the answer: a reader that fails leaves the list empty. */
async function personNames(finance: Parameters<typeof listPersonNames>[0]): Promise<string[]> {
  try {
    return await listPersonNames(finance);
  } catch {
    return [];
  }
}

const MAX_NAMES_SENT = 20;

/**
 * No one matched the name the model sent. The names that exist go back with it, so a name the model transliterated
 * ("Khaled" for خالد) or misheard is asked again as it is recorded, instead of being answered as "nobody". Names that
 * share a word with the one asked come first, so a long list never cuts off the person who was meant.
 */
function noSuchPerson(person: string, recorded: string[]): string {
  const words = (name: string) => foldName(name).split(" ").filter((word) => word.length > 1);
  const asked = words(person);
  const near = (name: string) => words(name).some((word) => asked.some((other) => sameName(word, other)));
  const names = [...new Set(recorded)];
  const known = [...names.filter(near), ...names.filter((name) => !near(name))].slice(0, MAX_NAMES_SENT);
  return known.length
    ? `مفيش حد متسجل باسم «${person}». الأسماء المتسجلة: ${known.join("، ")}. لو حد منهم هو المقصود، اسأل تاني بالاسم زي ما هو متسجل؛ لو لأ، قول إنه مش متسجل.`
    : `مفيش حد متسجل باسم «${person}».`;
}

function outcome(
  built: Built,
  ctx: ToolContext & { exactReadout?: boolean },
  periodLabel: string,
): ToolRunOutcome {
  ctx.ledger.nextBatch();
  const mode = renderModeOf(ctx);
  // Given a 0, the chat said «صرفت 0 جنيه» for days nobody recorded. With no figure it says that nothing is recorded.
  if (mode === "text" && built.coverage === EMPTY_NOTE && built.facts.every((fact) => fact.value === 0)) {
    return { response: { ok: true, period: periodLabel, empty: true, facts: [], coverage: EMPTY_NOTE } };
  }
  const facts = built.facts.map((fact, index) => {
    const entry = ctx.ledger.add({
      id: `mq_${index}`,
      label: fact.label,
      value: fact.value,
      source: "ledger",
      exact: fact.exact ?? ctx.exactReadout,
      unit: fact.unit,
      ...(fact.metric ? { metric: fact.metric } : {}),
      period: periodLabel,
      ...(fact.unit && fact.unit !== "EGP" && fact.unit !== "EGP/day" && fact.unit !== "EGP/month"
        ? { say: String(fact.value) }
        : {}),
    });
    // Voice gets spoken `say` (no duplicate raw `value`); text & analyst get raw `value` (no spoken `say`).
    // `calculate` takes `ref`, and the UI card receives raw `value` directly from `built.facts`.
    return {
      ref: entry.ref,
      label: fact.label,
      ...(mode === "voice" ? { say: entry.say } : { value: fact.value }),
      ...(entry.unit !== "EGP" ? { unit: entry.unit } : {}),
      ...(fact.meta ?? {}),
    };
  });
  const cardCoverage =
    built.cardCoverage !== undefined
      ? (built.cardCoverage ?? undefined)
      : built.coverage;
  const card: VoiceFactCard | undefined =
    mode === "analyst"
      ? undefined
      : {
          kind: "fact",
          id: `mq_${Date.now()}`,
          title: built.title,
          period: periodLabel,
          items: built.facts
            .filter((fact) => !fact.unit || fact.unit === "EGP" || fact.unit === "EGP/day" || fact.unit === "EGP/month")
            .slice(0, 8)
            .map((fact) => ({ label: fact.label, value: fact.value, unit: fact.unit ?? "EGP" })),
          coverage: cardCoverage,
        };
  return {
    response: {
      ok: true,
      period: periodLabel,
      facts,
      ...(built.coverage ? { coverage: built.coverage } : {}),
      ...built.extra,
    },
    ...(card ? { card } : {}),
  };
}

/** A read that stopped at the finance layer's row limit (ROW_LIMIT): the period's total is still exact. */
const PARTIAL_NOTE =
  "الفترة دي فيها عمليات كتير أوي، فالرقم ده من أحدث عشر آلاف عملية بس؛ الإجمالي الكامل للفترة مظبوط لو اتسأل عنه من غير تصنيف.";
const EMPTY_NOTE =
  "مفيش حاجة متسجلة في الفترة دي. ده مش معناه إن مفيش صرف، يمكن ماتسجلش.";

const MONTH_NAMES = [
  "يناير",
  "فبراير",
  "مارس",
  "أبريل",
  "مايو",
  "يونيو",
  "يوليو",
  "أغسطس",
  "سبتمبر",
  "أكتوبر",
  "نوفمبر",
  "ديسمبر",
];

/** The month asked about (YYYY-MM), last month when none is given: the last one with a whole report. */
function monthFor(
  args: Record<string, unknown>,
  now: Date,
): { month: string; input: FinancePeriodInput; label: string } {
  const today = businessDateKey(now);
  const asked = str(args.month);
  let month: string;
  // A month still to come is read as this month so far.
  if (asked && /^\d{4}-\d{2}$/.test(asked))
    month = asked > today.slice(0, 7) ? today.slice(0, 7) : asked;
  else {
    const [y, m] = today.split("-").map(Number);
    month = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  }
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = `${month}-${String(last).padStart(2, "0")}`;
  return {
    month,
    input: {
      period: "custom",
      startDate: `${month}-01`,
      endDate: end < today ? end : today,
    },
    label: `${MONTH_NAMES[m - 1]} ${y}`,
  };
}

/** How a transaction got its category, in the user's words. */
const CLASSIFIED_BY: Record<string, string> = {
  rule_engine: "قاعدة ثابتة من كلامك",
  ai: "الذكاء الاصطناعي",
  manual: "انت اخترته بنفسك",
  vision: "من صورة الإيصال",
  system: "النظام",
};

const RATING: Record<string, string> = {
  easy: "سهلة",
  moderate: "متوسطة",
  challenging: "صعبة",
  unknown: "لسه مش معروفة",
};

/**
 * A stored subcategory as the user would say it: Arabic as written, a registry id ("restaurant") by its Arabic name,
 * and nothing for any other English key, which would otherwise be read out in English.
 */
function subCategoryName(
  category: string | null | undefined,
  sub: string | null | undefined,
): string | null {
  if (!sub) return null;
  if (!/^[a-z0-9_]+$/i.test(sub)) return sub;
  const id = canonicalCategoryId(category);
  return (
    CATEGORIES.find((entry) => entry.id === id)?.subcategories?.find(
      (entry) => entry.id === sub,
    )?.name_ar ?? null
  );
}

/** A stored category (often an English key such as "transport") as the user would say it. */
export function categoryName(
  category: string | null | undefined,
  sub?: string | null,
): string {
  const main = arabicDisplayName(
    canonicalCategoryId(category) === "uncategorized"
      ? category
      : canonicalCategoryId(category),
  );
  const subName = subCategoryName(category, sub);
  return subName ? `${main} / ${subName}` : main;
}

interface Found {
  id: number;
  amount: number;
  category: string;
  subCategory?: string | null;
  description?: string | null;
  date: string;
}

/**
 * One transaction the user describes: by a word from it ("أوبر"), by a category they name ("المواصلات", which is a
 * category, not text to find), and by its amount when they say one ("الأربعين جنيه").
 */
async function findTransaction(
  finance: FinanceContext,
  input: FinancePeriodInput,
  search: string | undefined,
  category: string | undefined,
  amount: number | undefined,
  types: string[] | undefined,
): Promise<Found | null> {
  const idOf = (word: string | undefined) =>
    word && canonicalCategoryId(word) !== "uncategorized"
      ? canonicalCategoryId(word)
      : undefined;
  const namedCategory = idOf(category);
  // The words as written first ("أوبر" is a merchant before it is the ride-hailing category), then as a category.
  // The amount is a filter over the whole period, applied before the list is cut (it used to filter the latest 30).
  if (amount !== undefined) {
    const byText = await getFinanceTransactions(finance, {
      ...input,
      category: namedCategory,
      amount,
      text: search,
      limit: 1,
      transactionTypes: types,
    });
    if (byText.transactions[0]) return byText.transactions[0];
    const searchCategory = idOf(search);
    if (!search || !searchCategory) return null;
    const byCategory = await getFinanceTransactions(finance, {
      ...input,
      category: searchCategory,
      amount,
      limit: 1,
      transactionTypes: types,
    });
    return byCategory.transactions[0] ?? null;
  }
  const byText = search
    ? await getTransactionLookup(finance, search, namedCategory, types, input)
    : null;
  if (byText) return byText;
  const categoryId = namedCategory ?? idOf(search);
  return categoryId
    ? getTransactionLookup(finance, "", categoryId, types, input)
    : null;
}

/**
 * Every read first checks whether the user's records moved since the call last looked without a write of its own
 * (a bank message arrived, another device recorded something): then every figure said before is out of date, and
 * the answer says so.
 */
async function run(
  args: Record<string, unknown>,
  ctx: ToolContext,
): Promise<ToolRunOutcome> {
  let changed = false;
  if (ctx.records) {
    const generation = await getFinanceCacheGen(
      ctx.identity.userId,
      ctx.identity.userType,
    ).catch(() => null);
    if (generation !== null) {
      changed =
        ctx.records.seen !== null &&
        generation !== ctx.records.seen &&
        ctx.ledger.markRecordsChanged() > 0;
      ctx.records.seen = generation;
    }
  }
  const exactReadout = typeof args.exact === "boolean" ? args.exact
    : ["total", "compare", "balance", "budgets", "goals", "transactions", "why"].includes(String(args.metric ?? "total"));
  const result = await answer(args, { ...ctx, exactReadout });
  if (!changed) return result;
  return {
    ...result,
    response: {
      ...result.response,
      records_changed: isTextChannel(ctx)
        ? "اتسجلت عمليات جديدة (رسالة بنك أو جهاز تاني): الأرقام دي هي الأحدث."
        : "اتسجلت عمليات جديدة من ساعة ما بدأت المكالمة (رسالة بنك أو جهاز تاني): الأرقام اللي اتقالت قبل كده ممكن تكون اتغيرت، والأرقام دي هي الأحدث.",
    },
  };
}

async function answer(
  args: Record<string, unknown>,
  ctx: ToolContext & { exactReadout?: boolean },
): Promise<ToolRunOutcome> {
  if ((COACH_METRICS as readonly string[]).includes(String(args.metric))) {
    if (!ctx.coach)
      return {
        response: {
          ok: false,
          error: "not_available",
          say: "ده مش متاح في المكالمة دي.",
        },
      };
    const reply = (built: Built, periodLabel: string) =>
      outcome(built, ctx, periodLabel);
    return args.metric === "plan"
      ? planAnswer(ctx, reply)
      : commitmentsAnswer(ctx, reply);
  }
  const metric = (METRICS as readonly string[]).includes(String(args.metric))
    ? String(args.metric)
    : "total";
  // Looking for one transaction or what a category holds reaches back three months unless a period is named;
  // totals and comparisons default to this month (the salary cycle when there is one).
  const lookup =
    metric === "why" ||
    metric === "includes" ||
    (metric === "transactions" && (args.latest === true || num(args.amount) !== undefined));
  // Days sent without period «custom» are still the days asked about, never the month said under their name.
  const periodName = (PERIODS as readonly string[]).includes(
    String(args.period),
  )
    ? (String(args.period) as Period)
    : validKey(str(args.from)) || validKey(str(args.to))
      ? "custom"
      : lookup
        ? "last_90_days"
        : "this_month";
  const finance: FinanceContext = {
    userId: ctx.identity.userId,
    userType: ctx.identity.userType,
    salaryDay: PERIOD_FREE_METRICS.has(metric) ? undefined : await ctx.salaryDay(),
    // «امبارح» is the day before the call's own clock, the clock its labels and custom days are read from.
    referenceDate: ctx.now(),
  };
  // A business's own ledger, apart from the personal one: only the user's business, only on a plan that has them.
  let business: { id: number; name: string } | null = null;
  if (args.scope === "business") {
    if (!(BUSINESS_METRICS as readonly string[]).includes(metric)) {
      return {
        response: {
          ok: false,
          error: "personal_only",
          say: "ده بيتحسب للحساب الشخصي بس، مش للمشروع. قول كده واسأله لو عايز الشخصي.",
        },
      };
    }
    const found = await ctx.app.business(ctx.identity);
    if (found === "not_in_plan") {
      return {
        response: {
          ok: false,
          error: "not_in_plan",
          say: "حسابات الشغل مش في باقته. قول كده بهدوء، ولو حابب يشوف الباقات من «باقتي».",
        },
      };
    }
    if (found === "none") {
      return {
        response: {
          ok: false,
          error: "no_business",
          say: "مفيش حساب شغل متسجل له. لو عايز يفصل مصاريف شغله يقدر يعمله من «حساب الشغل».",
        },
      };
    }
    business = found;
    finance.businessId = found.id;
  }
  if (periodName === "custom") {
    const problem = customPeriodProblem(args);
    if (problem) {
      return {
        response: {
          ok: false,
          error: "invalid_period",
          field: problem,
          say: "الفترة مش واضحة. ابعت from و to كأيام YYYY-MM-DD (from قبل to)، ولو المستخدم ما حددش اليوم اسأله عنه في جملة قصيرة.",
        },
      };
    }
  }
  const named = periodFor(periodName, args, ctx.now());
  const input = named.input;
  // "This month" follows the salary day when there is one (the finance layer's current_month): said as the cycle it is.
  const period =
    periodName === "this_month" && (finance.salaryDay ?? 1) > 1
      ? "الدورة دي (من يوم القبض)"
      : named.label;
  // A business's figures say whose they are, so they are never taken for the person's.
  const label = business ? `${period} — مشروع ${business.name}` : period;
  const txType =
    args.type === "income" || args.type === "transfer" || args.type === "investment"
      ? (args.type as "income" | "transfer" | "investment")
      : "expense";
  const income = txType === "income";
  const mode = renderModeOf(ctx);
  // A category's own name sent as words to search («أكل والشرب») is that category: no entry spells it so, and the text
  // search answered «مفيش أكل امبارح» while the category held 2,396.8.
  const searched = str(args.search, 60);
  const searchNamesCategory =
    !str(args.category, 60) &&
    searched !== undefined &&
    canonicalCategoryId(searched) !== "uncategorized" &&
    namesCategory(searched);
  const category = str(args.category, 60) ?? (searchNamesCategory ? searched : undefined);
  const search = searchNamesCategory ? undefined : searched;
  // A recorded person's name sent as words to search ("خالد اداني كام؟" came as search "خالد", and found no entry
  // whose text says خالد) is a question about that person, answered whole like one. Only load personNames when needed.
  const explicitPerson = str(args.person, 60);
  const person =
    explicitPerson ??
    (search && !business && (metric === "transactions" || metric === "total") &&
    (await personNames(finance)).some((name) => contactKey(name) === contactKey(search))
      ? search
      : undefined);
  const limit = Math.min(8, Math.max(1, Math.floor(num(args.limit) ?? 5)));

  // «مستقر ولا لأ؟»، «وضعي إيه؟»: the month picture as one card (api/services/finance-semantic-layer/money-picture.ts).
  if (metric === "picture") {
    const picture = await getMoneyPicture({ userId: ctx.identity.userId, userType: ctx.identity.userType }, ctx.now());
    const whole = (value: number) => Math.round(value);
    const facts: Built["facts"] = [
      { label: "اتصرف لحد النهارده", value: picture.spent, exact: true },
      { label: "منه ثابت (اشتراكات وفواتير وأقساط)", value: picture.fixed },
      { label: "ومتغير", value: picture.variable },
      { label: "المتغير في اليوم", value: whole(picture.variablePerDay), unit: "EGP/day" },
      ...(picture.incomeSource !== "none"
        ? [{ label: picture.incomeSource === "recorded" ? "الدخل المسجّل" : "الدخل المتوقع (البروفايل)", value: picture.income, metric: "income" as const }]
        : []),
      ...(picture.dueTillPayday > 0 ? [{ label: "عليك لحد القبض", value: picture.dueTillPayday }] : []),
      ...(picture.projectedLeft !== null ? [{ label: "المتوقع يفضل يوم القبض", value: whole(picture.projectedLeft) }] : []),
      ...(picture.spendablePerDay !== null ? [{ label: "تقدر تصرف في اليوم لحد القبض", value: whole(picture.spendablePerDay), unit: "EGP/day" as const }] : []),
      ...(picture.monthlyCapacity !== null ? [{ label: "الشهر العادي بيفضّل", value: whole(picture.monthlyCapacity), unit: "EGP/month" as const }] : []),
    ];
    const alerts = [
      ...picture.negativeWallets.map((wallet) => `رصيد ${wallet.name} بالسالب؛ غالباً عملية ناقصة أو الرصيد محتاج يتحدّث.`),
      ...picture.repeatedCharges.map((charge) => `${repeatedChargeSay(charge)}.`),
      ...(picture.previousPartial && picture.firstRecordedDay ? [`التسجيل بدأ ${picture.firstRecordedDay}؛ الشهر اللي فات مش كامل.`] : []),
    ];
    return outcome(
      {
        title: "وضعك الشهر ده",
        facts,
        extra: {
          fixed_vs_variable: "الثابت بيتدفع مرة في الشهر؛ التوقع بيمد المتغير بس على الأيام الباقية.",
          ...(picture.goals.length ? { goals: picture.goals.map((goal) => ({ title: goal.title, saved: goal.saved, remaining: goal.remaining, months_at_this_pace: goal.months })) } : {}),
        },
        ...(alerts.length ? { coverage: alerts.join(" ") } : {}),
      },
      ctx,
      picture.period.label,
    );
  }

  if (metric === "balance") {
    const wallets = await getWalletSummary(finance);
    const today = businessDateKey(ctx.now());
    const slice = wallets.wallets.slice(0, limit);
    const hasBankSource = slice.some((w) => w.source === "bank_message");
    const hasManualOrUnknown = slice.some((w) => w.source !== "bank_message");
    const staleCutoff = shiftKey(today, -7);
    const hasOld = slice.some((w) => w.observedDay && w.observedDay < staleCutoff);
    const hasUnknownAge = slice.some((w) => !w.observedDay);
    const balanceCoverage =
      wallets.walletCount === 0
        ? "مفيش محافظ متسجلة."
        : hasBankSource && !hasManualOrUnknown
          ? hasOld
            ? "الأرصدة من رسايل البنك ومتحركة بالعمليات؛ فيه رصيد قديم (old) اسأل لو اتغير."
            : "الأرصدة متحدثة من رسايل البنك ومتحركة بالعمليات المسجلة."
          : [
              "الرصيد هو آخر رصيد متسجل (من رسالة بنك لو source=bank_message أو كتبه المستخدم) ومتحرك باللي اتسجل على المحفظة؛ مش كشف حساب بنكي.",
              hasOld || hasUnknownAge ? "لو التاريخ قديم (old) أو مش معروف، وضّح ده واسأل عن الرصيد دلوقتي." : null,
            ]
              .filter(Boolean)
              .join(" ");
    const balanceCardCoverage =
      wallets.walletCount === 0
        ? "مفيش محافظ متسجلة لسه."
        : hasBankSource && !hasManualOrUnknown
          ? hasOld
            ? "الأرصدة من رسايل البنك ومتحركة بالعمليات، وفيه رصيد قديم محتاج مراجعة."
            : "الأرصدة من رسايل البنك ومتحركة بالعمليات المسجلة."
          : hasOld || hasUnknownAge
            ? "الرصيد مبني على آخر رصيد اتسجل والعمليات اللي بعده، وفيه رصيد قديم محتاج تحديث."
            : "الرصيد مبني على آخر رصيد اتسجل والعمليات اللي بعده.";
    return outcome(
      {
        title: "أرصدة المحافظ",
        facts: [
          { label: "إجمالي الأرصدة المسجلة", value: wallets.totalBalance },
          ...slice.map((wallet) => ({
            // A credit card that keeps its position says what it owes, never a negative balance (decision 0069).
            label: wallet.creditMeaning === "owed" ? `${wallet.name} (عليه)` : wallet.name,
            value: wallet.creditMeaning === "owed" ? Math.max(0, -wallet.balance) : wallet.balance,
            meta: {
              wallet_id: wallet.id,
              ...(wallet.provider ? { provider: wallet.provider } : {}),
              ...(wallet.lastFourDigits ? { last_four: wallet.lastFourDigits } : {}),
              ...(wallet.source ? { source: wallet.source } : {}),
              ...(wallet.balanceKind !== "unknown" ? { account_kind: wallet.balanceKind } : {}),
              ...(wallet.creditMeaning ? { credit: wallet.creditMeaning } : {}),
              entered: wallet.observedDay ?? "مش معروف امتى",
              ...(wallet.observedDay && wallet.observedDay < staleCutoff ? { old: true } : {}),
            },
          })),
        ],
        coverage: balanceCoverage,
        cardCoverage: balanceCardCoverage,
      },
      ctx,
      "دلوقتي",
    );
  }

  if (metric === "goals") {
    const progress = await getGoalProgress(finance);
    const goals = progress.goals
      .filter((goal) => goal.status === "active")
      .slice(0, limit);
    return outcome(
      {
        title: "الأهداف",
        facts: goals.map((goal) => ({
          label: `هدف ${goal.title}`,
          value: goal.targetAmount,
          meta: {
            goal_id: goal.id,
            saved: goal.savedAmount,
            ...(goal.monthlyNeeded != null ? { monthly_needed: goal.monthlyNeeded } : {}),
            ...(goal.estimatedMonthsNeeded != null ? { months: goal.estimatedMonthsNeeded } : {}),
            ...(goal.targetDate ? { target_day: goal.targetDate } : {}),
          },
        })),
        coverage: goals.length
          ? "المدة تقدير من الدخل والمصروف."
          : "مفيش أهداف شغالة.",
      },
      ctx,
      "دلوقتي",
    );
  }

  if (metric === "budgets") {
    const all = await ctx.app.listBudgets(ctx.identity);
    const budgets = all
      .filter((budget) => budget.status !== "paused")
      .slice(0, limit);
    const paused = all.filter((budget) => budget.status === "paused");
    const pcts = budgets.map((budget, i) =>
      recordPercentFact(ctx, `mq_budget_pct_${i}`, `نسبة المستهلك من ميزانية ${budget.title}`, budget.percent, "الدورة دي"),
    );
    return outcome(
      {
        title: "الميزانيات",
        facts: budgets.flatMap((budget, i) => [
          {
            label: `ميزانية ${budget.title}`,
            value: budget.limit,
            metric: "budget" as const,
            meta: {
              budget_id: budget.id,
              pct_ref: pcts[i].ref,
              ...(mode === "voice" ? { used_say: pcts[i].say } : { pct: pcts[i].value }),
              ...(budget.exceeded ? { over: true } : {}),
            },
          },
          { label: `المصروف من ${budget.title}`, value: budget.spent, metric: "spending" as const },
        ]),
        extra: paused.length
          ? {
              paused: paused.map((budget) => ({
                budget: budget.title,
                budget_id: budget.id,
              })),
            }
          : {},
        coverage: budgets.length
          ? undefined
          : paused.length
            ? "كل الميزانيات واقفة."
            : "مفيش ميزانيات متعملة.",
      },
      ctx,
      "الدورة دي",
    );
  }

  if (metric === "report") {
    const {
      month,
      input: monthInput,
      label: monthLabel,
    } = monthFor(args, ctx.now());
    const [summary, breakdown, stored] = await Promise.all([
      getFinanceSummary(finance, monthInput),
      getFinanceBreakdown(finance, {
        ...monthInput,
        granularity: "category",
        limit: 3,
      }),
      readStoredReport(ctx.identity, month),
    ]);
    // A written report may state its own figures; saying them back is quoting it, not inventing them.
    for (const point of stored?.points ?? [])
      for (const number of extractSpokenNumbers(point))
        ctx.ledger.noteUserValue(number.value);
    return outcome(
      {
        title: `تقرير ${monthLabel}`,
        facts: [
          { label: "المصروف", value: summary.totalExpense },
          { label: "الدخل", value: summary.totalIncome },
          ...breakdown.items
            .slice(0, 3)
            .map((item) => ({ label: item.name, value: item.amount })),
        ],
        extra: stored
          ? {
              report: stored.points,
              written_on: stored.writtenOn,
              from:
                stored.source === "analysis"
                  ? "تحليل الشهر في التطبيق"
                  : "تقرير آخر الشهر",
            }
          : {},
        coverage: !summary.transactionCount
          ? EMPTY_NOTE
          : stored
            ? undefined
            : "مفيش تقرير مكتوب للشهر ده؛ دي أرقامه بس.",
      },
      ctx,
      monthLabel,
    );
  }

  if (metric === "drivers") {
    // What moved between the same stretch of days in the two periods, category by category.
    const before = comparableBefore(input, finance);
    const [now, then] = await Promise.all([
      getFinanceBreakdown(finance, {
        ...input,
        granularity: "category",
        limit: 12,
      }),
      getFinanceBreakdown(finance, {
        ...before.input,
        granularity: "category",
        limit: 12,
      }),
    ]);
    const previous = new Map(
      then.items.map((item) => [item.name, item.amount]),
    );
    const names = new Set([
      ...now.items.map((item) => item.name),
      ...previous.keys(),
    ]);
    const changes = [...names]
      .map((name) => ({
        name,
        diff:
          (now.items.find((item) => item.name === name)?.amount ?? 0) -
          (previous.get(name) ?? 0),
      }))
      .filter((change) => Math.abs(change.diff) >= 1)
      .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
      .slice(0, 3);
    const partial = await partialBefore(finance, before.input);
    return outcome(
      {
        title: "إيه اللي اتغير",
        facts: changes.map((change) => ({
          label: `${change.name} ${change.diff > 0 ? "زاد" : "قل"}`,
          value: Math.abs(change.diff),
        })),
        coverage: partial ? partial.model : changes.length ? undefined : "مفيش فرق يذكر.",
        ...(partial ? { cardCoverage: partial.card } : {}),
      },
      ctx,
      `${label} مقارنة بـ ${before.label}`,
    );
  }

  if (metric === "why") {
    const amount = num(args.amount);
    if (!search && !category && amount === undefined) {
      return {
        response: {
          ok: false,
          error: "missing_search",
          say: "اسأل عن أنهي عملية: المحل أو الحاجة أو المبلغ.",
        },
      };
    }
    const found = await findTransaction(
      finance,
      input,
      search,
      category,
      amount,
      ["expense"],
    );
    const trace = found
      ? await getClassificationTrace(
          finance,
          found.description || search || "",
          input,
        )
      : null;
    const described = [
      search,
      category,
      amount !== undefined ? `${amount} جنيه` : "",
    ]
      .filter(Boolean)
      .join(" ");
    if (!found)
      return outcome(
        {
          title: described,
          facts: [],
          coverage: `مالقيتش عملية زي «${described}» في ${label}.`,
        },
        ctx,
        label,
      );
    const tx =
      trace && trace.transaction.id === found.id ? trace.transaction : found;
    const confidencePct =
      trace && typeof trace.confidence === "number"
        ? recordPercentFact(ctx, "mq_why_conf", "نسبة تأكد التصنيف", trace.confidence, label)
        : null;
    return outcome(
      {
        title: `تصنيف ${tx.description || described}`,
        facts: [
          {
            label: tx.description || categoryName(tx.category),
            value: tx.amount,
            exact: true,
          },
        ],
        extra: {
          // change_draft recategorize names the entry by this.
          expense_id: tx.id,
          category: categoryName(tx.category, tx.subCategory),
          by:
            trace && trace.transaction.id === found.id
              ? (CLASSIFIED_BY[String(trace.parsedBy)] ?? "التصنيف التلقائي")
              : "التصنيف التلقائي",
          ...(confidencePct
            ? mode === "voice"
              ? { sure: confidencePct.say }
              : { sure_pct: confidencePct.value, sure_ref: confidencePct.ref }
            : {}),
          date: tx.date,
        },
        coverage: "لو التصنيف مش مظبوط، ممكن نغيره (change_draft recategorize بالـexpense_id ده).",
        cardCoverage: "تقدر تطلب تغيير التصنيف لو مش مظبوط.",
      },
      ctx,
      label,
    );
  }

  if (metric === "includes") {
    if (!category)
      return {
        response: {
          ok: false,
          error: "missing_category",
          say: "اسأل عن أنهي فئة.",
        },
      };
    const inclusion = await getCategoryInclusion(finance, category, input);
    return outcome(
      {
        title: `إيه اللي في ${category}`,
        facts: inclusion.sampleTransactions.slice(0, 3).map((tx) => ({
          label: tx.description,
          value: tx.amount,
          exact: true,
        })),
        extra: {
          places: inclusion.merchants.slice(0, 5),
          count: inclusion.totalMatched,
        },
        coverage: inclusion.totalMatched ? undefined : EMPTY_NOTE,
      },
      ctx,
      label,
    );
  }

  if (metric === "feasibility") {
    const amount = num(args.amount);
    if (!amount || amount <= 0)
      return {
        response: {
          ok: false,
          error: "missing_amount",
          say: "اسأل عن المبلغ.",
        },
      };
    // A month that spends more than it earns has no surplus: its shortfall is said as one, never as zero.
    // The month's surplus, what is in the wallets as recorded, and the goals it would compete with.
    const [feasibility, wallets, progress] = await Promise.all([
      getGoalFeasibility(finance, {
        period: "current_month",
        targetAmount: amount,
      }),
      getWalletSummary(finance),
      getGoalProgress(finance),
    ]);
    const goals = progress.goals
      .filter((goal) => goal.status === "active")
      .slice(0, 2);
    return outcome(
      {
        title: "تقدر عليها؟",
        facts: [
          { label: "المبلغ", value: amount, exact: true },
          ...(feasibility.monthlyCapacity === null
            ? []
            : feasibility.monthlyCapacity >= 0
              ? [
                  {
                    label: "اللي بيفضل في الشهر",
                    value: Math.round(feasibility.monthlyCapacity),
                  },
                ]
              : [
                  {
                    label: "العجز في الشهر (المصروف أكتر من الدخل المسجل)",
                    value: Math.round(-feasibility.monthlyCapacity),
                  },
                ]),
          ...(wallets.walletCount
            ? [{ label: "الأرصدة المسجلة", value: wallets.totalBalance }]
            : []),
        ],
        extra: {
          months: feasibility.estimatedMonths,
          rating:
            RATING[feasibility.feasibilityRating] ??
            feasibility.feasibilityRating,
          cut_first: feasibility.topExpenseLevers
            .slice(0, 2)
            .map((lever) => lever.category),
          goals: goals.map((goal) => goal.title),
        },
        coverage:
          feasibility.monthlyCapacity === null
            ? "السجل لسه مش كفاية نعرف منه الشهر بيفضّل كام: محتاج الدخل وشهر كامل متسجل."
            : "من الدخل والمصروف والأرصدة زي ما اتسجلوا، مش كشف بنك.",
      },
      ctx,
      "الشهر ده",
    );
  }

  if (metric === "debts") {
    const standing = await ctx.app.debts(ctx.identity);
    const people = standing.people.slice(0, limit);
    const gam3eya =
      standing.gam3eya.installments > 0 || standing.gam3eya.received > 0;
    return outcome(
      {
        title: "ليك وعليك",
        facts: [
          ...(standing.owedToYou
            ? [
                {
                  label: "إجمالي اللي ليك عند الناس",
                  value: standing.owedToYou,
                },
              ]
            : []),
          ...(standing.youOwe
            ? [{ label: "إجمالي اللي عليك للناس", value: standing.youOwe }]
            : []),
          ...people.map((person) => ({
            label:
              person.balance > 0
                ? `${person.name} عليه ليك`
                : `إنت عليك لـ${person.name}`,
            value: Math.abs(person.balance),
            meta: {
              ...(person.contactId != null ? { contact_id: person.contactId } : {}),
              since: person.lastDate,
              moves: person.count,
            },
          })),
          ...(gam3eya
            ? [
                { label: "دفعت في الجمعية", value: standing.gam3eya.paid },
                { label: "قبضت من الجمعية", value: standing.gam3eya.received },
                {
                  label: "عدد أقساط الجمعية المدفوعة",
                  value: standing.gam3eya.installments,
                  unit: "count" as const,
                },
              ]
            : []),
        ],
        // What the numbers rest on: loans and gam3eya transfers recorded with their direction; nothing else.
        coverage:
          "محسوب من السلف والجمعيات المتسجلة كتحويل بس (من غير مواعيد استحقاق). اللي ماتسجلش مش محسوب.",
      },
      ctx,
      "لحد النهارده",
    );
  }

  if (metric === "installments") {
    const plans = (await ctx.app.installments(ctx.identity)).slice(0, limit);
    return outcome(
      {
        title: "الأقساط",
        facts: plans.flatMap((plan) => {
          const planMeta = {
            ...(plan.countedBy !== "ambiguous" ? { paid: plan.paid } : {}),
            of: plan.totalInstallments,
            counted: plan.countedBy,
          };
          return plan.countedBy === "ambiguous"
            ? [{ label: `قسط ${plan.title} الشهري`, value: plan.monthlyAmount, meta: planMeta }]
            : [
                { label: `قسط ${plan.title} الشهري`, value: plan.monthlyAmount, meta: planMeta },
                {
                  label: `أقساط ${plan.title} الفاضلة`,
                  value: plan.remaining,
                  unit: "count" as const,
                },
                { label: `الفاضل من ${plan.title}`, value: plan.remainingAmount },
              ];
        }),
        coverage: !plans.length
          ? "مفيش خطط أقساط متسجلة في التطبيق."
          : plans.every((plan) => plan.countedBy === "linked")
            ? "محسوبة من الدفعات المربوطة بمواعيد القسط."
            : "الخطط اللي فيها counted=ambiguous مش معروف دفعاتها تخص أنهي خطة؛ متقولش مبلغ نهائي للباقي. غير كده الدفعات غير المربوطة تقدير من مجموع المصاريف المطابقة.",
        cardCoverage: !plans.length
          ? "مفيش خطط أقساط متسجلة في التطبيق."
          : plans.every((plan) => plan.countedBy === "linked")
            ? "محسوبة من الدفعات المربوطة بمواعيد القسط."
            : "بعض الدفعات مش مربوطة بخطة معينة، فالباقي تقديري.",
      },
      ctx,
      "لحد النهارده",
    );
  }

  if (metric === "season") {
    const season = String(args.season ?? "");
    if (!(SEASONS as readonly string[]).includes(season)) {
      return {
        response: {
          ok: false,
          error: "missing_season",
          say: "اسأل عن أنهي موسم: رمضان، العيد، المدارس، الصيف.",
        },
      };
    }
    const year = num(args.year);
    const spending = await ctx.app.season(
      ctx.identity,
      season,
      year && year > 2000 ? Math.floor(year) : undefined,
    );
    if (!spending)
      return {
        response: {
          ok: false,
          error: "unknown_season",
          say: "مش لاقي مواعيد الموسم ده في السنة دي. قول كده.",
        },
      };
    return outcome(
      {
        title: `${spending.label}`,
        facts: [
          { label: `صرف ${spending.label}`, value: spending.total },
          ...(spending.previous
            ? [
                {
                  label: `نفس الموسم السنة اللي قبلها`,
                  value: spending.previous.total,
                },
              ]
            : []),
          ...spending.byCategory.slice(0, 3).map((row) => ({
            label: categoryName(row.category),
            value: row.amount,
          })),
        ],
        extra: { from: spending.startDay, to: spending.endDay },
        coverage: spending.count ? undefined : EMPTY_NOTE,
      },
      ctx,
      `${spending.label} (${spending.startDay} لـ ${spending.endDay})`,
    );
  }

  if (metric === "pending") {
    // Both: words the classifier needs an answer about, AND bank/wallet capture events waiting for review.
    const [pending, bank] = await Promise.all([
      readPendingQuestions(ctx.identity),
      readPendingBankMessages(ctx.identity).catch(() => ({ count: 0, items: [] })),
    ]);
    const bankItems = bank.items.map((item, idx) => {
      const fact = ctx.ledger.add({
        id: `mq_bank_pending_${idx}`,
        label: item.merchant || item.source || "رسالة بنك معلّقة",
        value: item.amount,
        source: "ledger",
        exact: true,
      });
      return {
        id: item.id,
        ref: fact.ref,
        ...(mode === "voice" ? { say: fact.say } : { amount: item.amount }),
        ...(item.currency !== "EGP" ? { currency: item.currency } : {}),
        ...(item.merchant ? { merchant: item.merchant } : {}),
        ...(item.source ? { source: item.source } : {}),
        ...(item.card_last_four ? { card_last_four: item.card_last_four } : {}),
        ...(item.day ? { day: item.day } : {}),
        kind: item.kind,
      };
    });
    const hasQuestions = pending.count > 0;
    const hasBank = bank.count > 0;
    return {
      response: {
        ok: true,
        count: pending.count,
        ...(hasQuestions ? { waiting: pending.items } : {}),
        ...(hasBank ? { bank_messages_count: bank.count, bank_messages: bankItems } : {}),
        say: hasQuestions && hasBank
          ? "فيه عمليات مستنية توضيح (نادي record_draft بردّه وclarification_id) وكمان رسايل بنك معلّقة للمراجعة في شاشة رسايل البنك."
          : hasQuestions
            ? "فيه عمليات ماتسجلتش لسه عشان ناقصها تفصيلة: اسأل سؤال أول واحدة، ولما يرد نادي record_draft بردّه في words ومعاه clarification_id."
            : hasBank
              ? "فيه رسايل بنك/محفظة معلّقة مستنية مراجعة وتصنيف من شاشة رسايل البنك في التطبيق."
              : "مفيش حاجة مستنية توضيح ولا رسايل بنك معلّقة.",
      },
    };
  }

  if (metric === "compare") {
    const before = comparableBefore(input, finance);
    // A category compares that category ("الأكل الشهر ده والشهر اللي فات"), never the whole ledger under its name.
    const [now, then] = category
      ? await Promise.all([
          getCategoryTotal(finance, category, input),
          getCategoryTotal(finance, category, before.input),
        ])
      : await Promise.all([
          getFinanceSummary(finance, input),
          getFinanceSummary(finance, before.input),
        ]);
    const currentValue = income ? now.totalIncome : now.totalExpense;
    const previousValue = income ? then.totalIncome : then.totalExpense;
    const partial = await partialBefore(finance, before.input);
    const change =
      previousValue > 0 && !partial
        ? Math.round(((currentValue - previousValue) / previousValue) * 100)
        : null;
    const changePct =
      change === null
        ? null
        : recordPercentFact(ctx, "mq_compare_pct", "نسبة الفرق عن الفترة اللي قبلها", Math.abs(change), label);
    return outcome(
      {
        title: category
          ? `مقارنة ${category}`
          : income
            ? "مقارنة الدخل"
            : "مقارنة المصروف",
        facts: [
          { label: label, value: currentValue },
          { label: before.label, value: previousValue },
          { label: "الفرق", value: Math.abs(currentValue - previousValue) },
        ],
        extra: {
          direction:
            currentValue > previousValue
              ? "more"
              : currentValue < previousValue
                ? "less"
                : "same",
          ...(changePct
            ? mode === "voice"
              ? { change: changePct.say, change_ref: changePct.ref }
              : { change_pct: changePct.value, change_ref: changePct.ref }
            : {}),
        },
        coverage: partial
          ? partial.model
          : now.transactionCount === 0 || then.transactionCount === 0
            ? EMPTY_NOTE
            : undefined,
        ...(partial ? { cardCoverage: partial.card } : {}),
      },
      ctx,
      `${label} مقارنة بـ ${before.label}`,
    );
  }

  if (metric === "breakdown") {
    // Inside one category, "where did it go" is its subcategories: grouped by category it is one line of itself.
    const asked = String(args.group_by);
    const granularity = (
      ["category", "sub_category", "day", "week", "month", "merchant"].includes(
        asked,
      )
        ? asked === "category" && category
          ? "sub_category"
          : asked
        : category
          ? "sub_category"
          : "category"
    ) as FinanceGranularity;
    const breakdown = await getFinanceBreakdown(finance, {
      ...input,
      category,
      granularity,
      limit,
    });
    // Entries without a shop come back as "unknown", which the call would read out in English; a subcategory stored as a
    // registry id is said by its Arabic name.
    const items = breakdown.items.slice(0, limit).map((item) => ({
      ...item,
      name:
        item.name === "unknown"
          ? "من غير اسم محل"
          : granularity === "sub_category"
            ? item.name === "general"
              ? "عام"
              : (subCategoryName(category, item.name) ?? item.name)
            : item.name,
    }));
    const itemPcts = items.map((item, i) =>
      recordPercentFact(ctx, `mq_share_${i}`, `نسبة ${item.name}`, item.percent, label),
    );
    return outcome(
      {
        title: "المصروف موزّع إزاي",
        facts: [
          { label: "الإجمالي", value: breakdown.totalExpense },
          ...items.map((item, i) => ({
            label: item.name,
            value: item.amount,
            meta: {
              pct_ref: itemPcts[i].ref,
              ...(mode === "voice" ? { share: itemPcts[i].say } : { pct: itemPcts[i].value }),
            },
          })),
        ],
        coverage: breakdown.partial
          ? PARTIAL_NOTE
          : breakdown.items.length
            ? undefined
            : EMPTY_NOTE,
      },
      ctx,
      label,
    );
  }

  // A question about a person is answered whole, whatever metric the model picked ("خالد اداني كام؟" came as
  // transactions of type income and returned the salary): what came from them, what went to them, and the loan
  // standing with them, which is neither income nor spending.
  if (person && (metric === "transactions" || metric === "total")) {
    const [total, standing] = await Promise.all([
      getPersonTotal(finance, person, input),
      business
        ? Promise.resolve(null)
        : ctx.app.debts(ctx.identity).catch(() => null),
    ]);
    // The loan is with the same contact the total is of. Someone deleted while a loan stands is found by name.
    const owing = standing?.people ?? [];
    const loan = total
      ? (owing.find((entry) => entry.contactId === total.contactId) ?? pickContact(owing, total.name))
      : contactAsked(owing, person);
    const known =
      !total && !loan
        ? [...(await personNames(finance)), ...owing.map((entry) => entry.name)]
        : [];
    const facts = [
      ...(total && total.totalIncome
        ? [
            {
              label: `اللي جالك من ${total.name} كدخل`,
              value: total.totalIncome,
            },
          ]
        : []),
      ...(total && total.totalExpense
        ? [{ label: `اللي اتدفع لـ${total.name}`, value: total.totalExpense }]
        : []),
      ...(loan && loan.balance
        ? [
            {
              label:
                loan.balance > 0
                  ? `${loan.name} عليه ليك (سلف)`
                  : `إنت عليك لـ${loan.name} (سلف)`,
              value: Math.abs(loan.balance),
            },
          ]
        : []),
    ];
    return outcome(
      {
        title: `فلوس ${person}`,
        facts,
        extra: {
          ...(total
            ? {
                income_count: total.incomeCount,
                spent_count: total.expenseCount,
              }
            : {}),
          ...(loan ? { loan_since: loan.lastDate } : {}),
        },
        coverage:
          !total && !loan
            ? noSuchPerson(person, known)
            : facts.length === 0
              ? `مفيش فلوس متسجلة مع ${total?.name ?? person} في ${label}.`
              : loan
                ? "السلفة مش دخل ولا مصروف: قولها كسلف (مين عليه لمين)، والدخل والمصروف بفترتهم."
                : undefined,
        cardCoverage:
          !total && !loan
            ? `مفيش حد متسجل باسم «${person}».`
            : facts.length === 0
              ? `مفيش فلوس متسجلة مع ${total?.name ?? person} في ${label}.`
              : loan
                ? "السلف منفصلة عن الدخل والمصروف."
                : null,
      },
      ctx,
      label,
    );
  }

  if (metric === "transactions") {
    const amount = num(args.amount);
    const typesFilter = txType === "expense" ? undefined : [txType];
    if (args.latest === true || amount !== undefined) {
      const match = await findTransaction(
        finance,
        input,
        search,
        category,
        amount,
        typesFilter,
      );
      const described = [search, amount !== undefined ? `${amount} جنيه` : ""]
        .filter(Boolean)
        .join(" ");
      return outcome(
        {
          title: `آخر عملية لـ ${described}`,
          facts: match
            ? [
                {
                  label: match.description || categoryName(match.category),
                  value: match.amount,
                  exact: true,
                },
              ]
            : [],
          extra: match
            ? {
                expense_id: match.id,
                date: match.date,
                category: categoryName(match.category, match.subCategory),
              }
            : {},
          coverage: match
            ? undefined
            : `مالقيتش عملية زي «${described}» في ${label}.`,
        },
        ctx,
        label,
      );
    }
    const [list, merchantTotal] = await Promise.all([
      getFinanceTransactions(finance, {
        ...input,
        category,
        ...(search ? { text: search } : {}),
        limit,
        transactionTypes: [txType],
      }),
      search && txType === "expense"
        ? getTextSpendingTotal(finance, search, input)
        : Promise.resolve(null),
    ]);
    return outcome(
      {
        title:
          txType === "transfer"
            ? "آخر التحويلات"
            : txType === "investment"
              ? "آخر الاستثمارات"
              : txType === "income"
                ? "آخر عمليات الدخل"
                : "آخر العمليات",
        facts: [
          ...(merchantTotal
            ? [{ label: `إجمالي المصروف على ${search} في ${label}`, value: merchantTotal.totalExpense, exact: true }]
            : []),
          ...list.transactions.slice(0, limit).map((tx) => ({
            label: tx.description || categoryName(tx.category),
            value: tx.amount,
            exact: true,
            // Its filing too: given only a name and an amount, the model named a category itself («اتسجلت في أكل
            // وشرب» for a charger filed under تسوق) and then offered to "fix" the record it had never read.
            meta: { date: tx.date, expense_id: tx.id, category: categoryName(tx.category, tx.subCategory) },
          })),
        ],
        extra: {
          total_matched: list.totalMatched,
          ...(merchantTotal
            ? {
                whole_period_spent: merchantTotal.totalExpense,
                note: "إجمالي الفترة مذكور لوحده؛ مبالغ العمليات المعروضة عينة من الفترة.",
              }
            : {}),
        },
        coverage: list.partial || merchantTotal?.partial ? PARTIAL_NOTE
          : list.transactions.length || merchantTotal?.transactionCount ? undefined : EMPTY_NOTE,
      },
      ctx,
      label,
    );
  }

  // total
  if (person) {
    const total = await getPersonTotal(finance, person, input);
    // Money from a person ("دخل من أحمد") is their income rows, never what was paid to them.
    const facts = !total
      ? []
      : income
        ? [{ label: `اللي جالك من ${total.name}`, value: total.totalIncome }]
        : [{ label: `اللي اتدفع لـ${total.name}`, value: total.totalExpense }];
    const count = total ? (income ? total.incomeCount : total.expenseCount) : 0;
    return outcome(
      {
        title: `فلوس ${person}`,
        facts,
        extra: total ? { count } : {},
        coverage: !total
          ? noSuchPerson(person, await personNames(finance))
          : count === 0
            ? `مفيش ${income ? "دخل" : "مصروف"} متسجل مربوط بـ${total.name} في ${label}.`
            : undefined,
        cardCoverage: !total
          ? `مفيش حد متسجل باسم «${person}».`
          : count === 0
            ? `مفيش ${income ? "دخل" : "مصروف"} متسجل مربوط بـ${total.name} في ${label}.`
            : null,
      },
      ctx,
      label,
    );
  }
  // A shop the model sent as a category ("طلبات" is the delivery app, and an alias of food): the user asked about the
  // shop, so its own spending answers, never the whole category said under the shop's name. Query once, never twice.
  let shopTotal = search && txType === "expense" ? await getTextSpendingTotal(finance, search, input) : null;
  let shopName = search && txType === "expense" ? search : undefined;
  if (!shopName && category && txType === "expense" && !namesCategory(category)) {
    const probe = await getTextSpendingTotal(finance, category, input);
    if (probe.transactionCount) {
      shopName = category;
      shopTotal = probe;
    }
  }
  if (shopName && shopTotal) {
    const named = shopTotal.matchedAs ?? shopName;
    return outcome(
      {
        title: `المصروف على ${named}`,
        facts: shopTotal.transactionCount
          ? [{ label: `المصروف على ${named}`, value: shopTotal.totalExpense }]
          : [],
        extra: shopTotal.transactionCount
          ? {
              count: shopTotal.transactionCount,
              places: shopTotal.places.map((place) => place.name),
              // The words as sent matched nothing; the closest word of the user's records was counted.
              ...(shopTotal.matchedAs ? { searched_as: shopTotal.matchedAs } : {}),
            }
          : {},
        coverage: shopTotal.partial
          ? PARTIAL_NOTE
          : shopTotal.transactionCount
            ? undefined
            : `مالقيتش صرف باسم «${shopName}» في ${label}.`,
      },
      ctx,
      label,
    );
  }
  if (category && (txType === "expense" || txType === "income")) {
    const total = await getCategoryTotal(finance, category, input);
    const value = income ? total.totalIncome : total.totalExpense;
    // Named as the category it counted, so a word that only leads to a category is not said as its own total.
    const counted = namesCategory(category) ? category : arabicDisplayName(canonicalCategoryId(category));
    return outcome(
      {
        title: counted,
        facts: [
          { label: income ? `دخل ${counted}` : `مصروف ${counted}`, value },
        ],
        extra: {
          count: total.transactionCount,
          top: total.topSubCategories
            .map((sub) => subCategoryName(category, sub.name))
            .filter(Boolean)
            .slice(0, 3),
        },
        coverage: total.partial
          ? PARTIAL_NOTE
          : total.transactionCount
            ? undefined
            : EMPTY_NOTE,
      },
      ctx,
      label,
    );
  }
  const summary = await getFinanceSummary(finance, input);
  if (txType === "transfer" || txType === "investment") {
    const isTransfer = txType === "transfer";
    const value = isTransfer ? summary.totalTransfers : summary.totalInvestments;
    return outcome(
      {
        title: isTransfer ? "التحويلات" : "الاستثمارات",
        facts: [{ label: isTransfer ? `تحويلات ${label}` : `استثمارات ${label}`, value }],
        extra: { count: summary.transactionCount },
        coverage: value > 0
          ? isTransfer
            ? "التحويلات منفصلة عن المصروف والدخل."
            : "الاستثمارات منفصلة عن المصروف والدخل."
          : EMPTY_NOTE,
      },
      ctx,
      label,
    );
  }
  return outcome(
    {
      title: income ? "الدخل" : "المصروف",
      facts: income
        ? [{ label: `دخل ${label}`, value: summary.totalIncome }]
        : [
            { label: `مصروف ${label}`, value: summary.totalExpense },
            ...(summary.period.daysTotal > 1
              ? [
                  {
                    label: "متوسط اليوم",
                    value: Math.round(summary.dailyAverageExpense),
                    unit: "EGP/day" as const,
                  },
                ]
              : []),
          ],
      extra: { count: summary.transactionCount },
      coverage: summary.transactionCount ? undefined : EMPTY_NOTE,
    },
    ctx,
    label,
  );
}

/**
 * Unified money_query tool: every financial read (spending, income, transfers, investments, balances with
 * provider/last-four/source, budgets, goals, commitments, plan, debts, installments, pending questions & bank
 * messages, reports, feasibility, seasons).
 */
export const moneyQueryCoach: VoiceTool = {
  declaration: {
    name: "money_query",
    description:
      "Read user records (spending, income, transfers, investments, balances, commitments, plan, debts, pending " +
      "questions & bank messages). Facts carry refs for calculate.",
    parameters: {
      type: "object",
      properties: {
        metric: { type: "string", enum: [...METRICS, ...COACH_METRICS] },
        period: {
          type: "string",
          enum: [...PERIODS],
          description: "Default salary cycle; compare uses same days before",
        },
        from: { type: "string", description: "YYYY-MM-DD (custom)" },
        to: { type: "string", description: "YYYY-MM-DD (custom)" },
        category: { type: "string", description: "User's Arabic category word" },
        person: { type: "string", description: "Exact person name in user's script" },
        search: { type: "string", description: "Merchant or word" },
        type: { type: "string", enum: ["expense", "income", "transfer", "investment"] },
        group_by: {
          type: "string",
          enum: ["category", "sub_category", "day", "week", "month", "merchant"],
          description: "Default sub_category when category set",
        },
        latest: { type: "boolean", description: "One latest match only" },
        limit: { type: "integer" },
        month: { type: "string", description: "YYYY-MM (report)" },
        season: { type: "string", enum: [...SEASONS] },
        year: { type: "integer" },
        amount: { type: "number", description: "EGP (feasibility or tx lookup)" },
        scope: { type: "string", enum: ["personal", "business"] },
      },
      required: ["metric"],
    },
  },
  run,
};
