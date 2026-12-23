/**
 * explore_entries: the chat's and WhatsApp's questions about the entries themselves ("the biggest", "how many times",
 * "since I began", "on Fridays"), measured by `ledger-explore.ts`. Figures come back as facts with refs, like
 * money_query's, with a card for the screen.
 */
import type { AgentChartBlock, AgentReceiptBlock } from "../../../contracts/agent-blocks";
import type { VoiceFactCard } from "../../../contracts/voice-protocol";
import { businessDateKey } from "../../lib/app-time";
import {
  exploreRows,
  GROUPINGS,
  KINDS,
  MEASURES,
  WEEKDAYS,
  type ExploreResult,
  type Grouping,
  type Kind,
  type Measure,
} from "../finance-semantic-layer/ledger-explore";
import { arabicDay, firstRecordedDay } from "../finance-semantic-layer/money-picture";
import { resolveFinancePeriod } from "../finance-semantic-layer/period-resolver";
import { brandLookup, loadRowsForPeriod, ROW_LIMIT } from "../finance-semantic-layer/resolvers";
import type { FinanceContext, FinancePeriodInput } from "../finance-semantic-layer/types";
import type { FactMetric, FactUnit } from "../voice/brain/facts";
import { customPeriodProblem, periodFor } from "../voice/brain/tools/money-query";
import { num, renderModeOf, str, type ToolContext, type VoiceTool } from "../voice/brain/tools/types";
import type { ToolRunOutcome } from "../voice/gateway/call-session";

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
] as const satisfies ReadonlyArray<Parameters<typeof periodFor>[0]>;

/** A call's card has no chart and no receipt of a deletion, so such a block travels beside the outcome. */
export interface ExploreOutcome extends ToolRunOutcome {
  block?: AgentChartBlock | AgentReceiptBlock;
}

const MEASURE_TITLES: Record<Measure, string> = {
  list: "آخر العمليات",
  sum: "الإجمالي",
  count: "عدد المرات",
  average: "المتوسط",
  largest: "أكبر العمليات",
  smallest: "أصغر العمليات",
};

function groupTitle(kind: Kind, groupBy: Grouping): string {
  const what =
    kind === "expense" ? "المصروف" : kind === "income" ? "الدخل" : kind === "transfer" ? "التحويلات" : kind === "investment" ? "الاستثمارات" : "العمليات";
  switch (groupBy) {
    case "category":
      return `${what} حسب التصنيف`;
    case "merchant":
      return `${what} حسب المحل`;
    case "day":
      return `${what} يوم بيوم`;
    case "weekday":
      return `${what} حسب يوم الأسبوع`;
    case "week":
      return `${what} أسبوع بأسبوع`;
    case "month":
      return `${what} شهر بشهر`;
  }
}

const oneOf = <T extends string>(list: readonly T[], value: unknown): T | undefined =>
  list.includes(value as T) ? (value as T) : undefined;

interface Line {
  label: string;
  value: number;
  unit?: FactUnit;
  /** Extra attributes of the fact the model reads: its day, category, count. */
  meta?: Record<string, unknown>;
}

/** Every weekday and a year of months fit; the rest are the top five. */
const defaultLimit = (groupBy?: Grouping) =>
  groupBy === "weekday" ? 7 : groupBy === "day" || groupBy === "week" || groupBy === "month" ? 12 : 5;

const metricOf = (kind: Kind): FactMetric | undefined => (kind === "expense" ? "spending" : kind === "income" ? "income" : undefined);

/** The totals the measure is about, ahead of any entries or groups. */
function totalsOf(result: ExploreResult, measure: Measure, kind: Kind, grouped: boolean): Line[] {
  const money = kind !== "all";
  const sum: Line = { label: "الإجمالي", value: result.sum };
  const count: Line = { label: "العدد", value: result.count, unit: "count" };
  const average: Line = { label: "متوسط المرة", value: result.average };
  if (grouped || measure === "list") {
    if (!money) return [count];
    return measure === "count" ? [count, sum] : [sum, count];
  }
  if (measure === "count") return money ? [count, sum, average] : [count];
  if (!money) return [];
  if (measure === "sum") return [sum, count];
  if (measure === "average") return [average, sum, count, { label: "متوسط اليوم", value: result.perDay, unit: "EGP/day" }];
  return [];
}

/** The period asked for and its name: everything recorded, or one of the usual ones as this account counts its month. */
function periodOf(
  asked: (typeof PERIODS)[number] | "all",
  args: Record<string, unknown>,
  now: Date,
  first: string | null,
  payday: boolean,
): { input: FinancePeriodInput; label: string } {
  if (asked === "all") {
    const today = businessDateKey(now);
    return {
      input: { period: "custom", startDate: first ?? today, endDate: today },
      label: first ? `من أول ما بدأت تسجّل، ${arabicDay(first)}` : "من أول ما بدأت تسجّل",
    };
  }
  const usual = periodFor(asked, args, now);
  if (asked === "this_month" && payday) return { ...usual, label: "الدورة دي (من يوم القبض)" };
  if (asked === "salary_cycle" && !payday) return { ...usual, label: "الشهر ده" };
  return usual;
}

function startedNote(first: string): string {
  return `التسجيل بدأ ${arabicDay(first)}، واللي قبل كده مش موجود (مش صفر).`;
}
const LIMIT_NOTE = "الفترة دي فيها عمليات كتير أوي، فالأرقام من أحدث عشر آلاف عملية بس.";

async function run(args: Record<string, unknown>, ctx: ToolContext): Promise<ExploreOutcome> {
  const measure = oneOf(MEASURES, args.measure) ?? "list";
  const kind = oneOf(KINDS, args.kind) ?? "expense";
  const groupBy = oneOf(GROUPINGS, args.group_by);
  const asked = oneOf([...PERIODS, "all"] as const, args.period) ?? (str(args.from) || str(args.to) ? "custom" : "salary_cycle");
  if (asked === "custom") {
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
  const now = ctx.now();
  const today = businessDateKey(now);
  const finance: FinanceContext = {
    userId: ctx.identity.userId,
    userType: ctx.identity.userType,
    salaryDay: await ctx.salaryDay(),
    referenceDate: now,
  };
  const first = await firstRecordedDay(finance);
  const { input, label } = periodOf(asked, args, now, first, (finance.salaryDay ?? 1) > 1);
  const period = resolveFinancePeriod(input, finance);
  const start = businessDateKey(period.startDate);
  const end = businessDateKey(period.endDate);
  const search = str(args.search, 60);
  const category = str(args.category, 60);
  const [rows, brand] = await Promise.all([
    loadRowsForPeriod(finance, period),
    search || category ? brandLookup(search ?? category!) : null,
  ]);
  const weekdays = (Array.isArray(args.weekdays) ? args.weekdays : []).flatMap((day) => oneOf(WEEKDAYS, day) ?? []);
  // The average a day runs over days that have passed and could have been recorded.
  const from = first && first > start && first <= today ? first : start;
  const result = exploreRows(rows, {
    measure,
    kind,
    from: start,
    to: end,
    daysFrom: from,
    daysTo: end < today ? end : today,
    category,
    search,
    brandNames: brand?.names,
    weekdays,
    minAmount: num(args.min_amount),
    maxAmount: num(args.max_amount),
    groupBy,
    limit: Math.min(12, Math.max(1, Math.floor(num(args.limit) ?? defaultLimit(groupBy)))),
  });

  const coverage: string[] = [];
  if (first && first > start && asked !== "all") coverage.push(startedNote(first));
  if (rows.length >= ROW_LIMIT) coverage.push(LIMIT_NOTE);
  if (!result.matched) {
    const since = asked === "all" && first ? ` من أول ما بدأت تسجّل، ${arabicDay(first)}` : " في الفترة دي";
    coverage.unshift(`مفيش حاجة متسجلة لده${since}. ده مش معناه إن مفيش ${kind === "income" ? "دخل" : "صرف"}، يمكن ماتسجلش.`);
    return { response: { ok: true, empty: true, period: label, facts: [], coverage: coverage.join(" ") } };
  }

  const grouped = result.groups.length > 0;
  const metric = metricOf(kind);
  const totals = totalsOf(result, measure, kind, grouped);
  const lines: Line[] = [
    ...totals,
    ...(grouped
      ? result.groups.map((group) => ({ label: group.label, value: group.sum, meta: { count: group.count } }))
      : measure === "list" || measure === "largest" || measure === "smallest"
        ? result.entries.map((entry) => ({ label: entry.label, value: entry.amount, meta: { date: entry.day, category: entry.category } }))
        : []),
  ].slice(0, 14);

  ctx.ledger.nextBatch();
  let added = 0;
  const addFact = (line: Line, value = line.value, unit: FactUnit = line.unit ?? "EGP") =>
    ctx.ledger.add({
      id: `ee_${added++}`,
      label: line.label,
      value,
      unit,
      source: "ledger",
      period: label,
      exact: true,
      ...(unit === "count" ? { say: String(value) } : metric ? { metric } : {}),
    });
  const refs: string[] = [];
  const facts = lines.map((line, index) => {
    const entry = addFact(line);
    refs.push(entry.ref);
    // A group's count and average are figures too: each gets a ref of its own to be said by.
    const group = index >= totals.length ? result.groups[index - totals.length] : undefined;
    return {
      ref: entry.ref,
      label: line.label,
      value: line.value,
      ...(entry.unit !== "EGP" ? { unit: entry.unit } : {}),
      ...line.meta,
      ...(group ? { count_ref: addFact(line, group.count, "count").ref } : {}),
      ...(group && measure === "average" ? { average: group.average, average_ref: addFact(line, group.average).ref } : {}),
    };
  });

  const peakRef = result.peak && refs[totals.length + result.groups.indexOf(result.peak)];
  const response = {
    ok: true,
    period: label,
    facts,
    ...(peakRef ? { [measure === "smallest" ? "lowest" : "highest"]: peakRef } : {}),
    ...(coverage.length ? { coverage: coverage.join(" ") } : {}),
  };
  if (renderModeOf(ctx) === "analyst") return { response };

  if (groupBy && result.groups.length >= 2) {
    const counted = measure === "count";
    return {
      response,
      block: {
        kind: "chart",
        chart: "bar",
        title: groupTitle(kind, groupBy),
        points: result.groups.map((group) => ({ label: group.label, value: counted ? group.count : group.sum })),
        unit: counted ? "times" : "EGP",
        period: label,
      },
    };
  }
  const card: VoiceFactCard = {
    kind: "fact",
    id: `ee_${Date.now()}`,
    title: MEASURE_TITLES[measure],
    period: label,
    // «times» is a unit the app says in its own language: «3 مرات», "3 times".
    items: lines.map((line) => ({ label: line.label, value: line.value, unit: line.unit === "count" ? "times" : (line.unit ?? "EGP") })),
    ...(coverage.length ? { coverage: coverage.join(" ") } : {}),
  };
  return { response, card };
}

export const exploreEntriesTool: VoiceTool = {
  declaration: {
    name: "explore_entries",
    description: "Search, count, average, sort or group recorded entries: biggest, how many times, all time, weekdays.",
    parameters: {
      type: "object",
      properties: {
        measure: { type: "string", enum: [...MEASURES] },
        kind: { type: "string", enum: [...KINDS], description: "Default expense" },
        period: { type: "string", enum: [...PERIODS, "all"], description: "Default salary cycle; all = since first record" },
        from: { type: "string", description: "YYYY-MM-DD (custom)" },
        to: { type: "string", description: "YYYY-MM-DD (custom)" },
        category: { type: "string", description: "Category in the user's own words, as narrow («أكل برّه» is not «أكل»)" },
        search: { type: "string", description: "Shop or word" },
        weekdays: { type: "array", items: { type: "string", enum: [...WEEKDAYS] } },
        min_amount: { type: "number" },
        max_amount: { type: "number" },
        group_by: { type: "string", enum: [...GROUPINGS] },
        limit: { type: "integer", description: "1-12, default 5" },
      },
      required: ["measure"],
    },
  },
  run,
};
