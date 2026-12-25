/**
 * What the person's last closed month says that is worth a word unasked: read from the ledger when asked, in their own
 * months (payday to payday when they have one), by the same totals every screen shows. A month the records began inside
 * is not a whole month: it says nothing and nothing is compared with it.
 */
import { businessDateKey, shiftMonthKey } from "../../lib/app-time";
import type { Artifact, ResolvedFact } from "../ai-kernel/types";
import { firstRecordedDay, incomeToCompare, salaryInMonth } from "./money-picture";
import { getFinanceSummary, getProfileSnapshot } from "./resolvers";

export interface ClosedMonth {
  /** "YYYY-MM", the month the period starts in. */
  month: string;
  totalIncome: number;
  totalExpense: number;
}

export interface ProactiveInsight {
  id: string;
  severity: "positive" | "info" | "warning";
  title: string;
  body: string;
  facts: ResolvedFact[];
  artifact: Artifact;
}

function money(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : 0;
}

function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 100);
}

function fact(id: string, label: string, value: string | number): ResolvedFact {
  return {
    id,
    dataNeedId: "proactive_insights",
    label,
    value,
    source: "manual",
    confidence: 1,
  };
}

function insightArtifact(insight: Omit<ProactiveInsight, "artifact">): Artifact {
  return {
    id: `proactive:${insight.id}`,
    type: "text_block",
    title: insight.title,
    payload: {
      severity: insight.severity,
      body: insight.body,
      facts: insight.facts.map((item) => ({
        label: item.label,
        value: item.value,
      })),
    },
  };
}

/** `salaryIn`: whether the salary is among the last month's incomes, not only a gift or a one-off sum. */
export function buildProactiveInsights(last: ClosedMonth & { salaryIn: boolean }, previous: ClosedMonth | null, expectedIncome: number | null): ProactiveInsight[] {
  const currentExpense = money(last.totalExpense);
  const currentNet = money(last.totalIncome - last.totalExpense);
  const previousExpense = previous ? money(previous.totalExpense) : 0;
  const change = previous ? percentChange(currentExpense, previousExpense) : null;
  const insights: Array<Omit<ProactiveInsight, "artifact">> = [];

  if (change !== null && change >= 25) {
    insights.push({
      id: "expense_spike",
      severity: "warning",
      title: "مصاريفك الشهر اللي فات زادت بشكل ملحوظ عن اللي قبله",
      body: `مصاريف ${last.month} أعلى من الشهر اللي قبله بحوالي ${change}%. راجع أكبر فئتين.`,
      facts: [
        fact("expense_spike:current", "current_expense", currentExpense),
        fact("expense_spike:previous", "previous_expense", previousExpense),
        fact("expense_spike:change", "change_percent", change),
      ],
    });
  }

  if (change !== null && change <= -15) {
    insights.push({
      id: "expense_improved",
      severity: "positive",
      title: "مصاريفك الشهر اللي فات قلت عن اللي قبله",
      body: `مصاريف ${last.month} أقل من الشهر اللي قبله بحوالي ${Math.abs(change)}%. كمّل كده.`,
      facts: [
        fact("expense_improved:current", "current_expense", currentExpense),
        fact("expense_improved:previous", "previous_expense", previousExpense),
        fact("expense_improved:change", "change_percent", change),
      ],
    });
  }

  const income = incomeToCompare({ recorded: last.totalIncome, expected: expectedIncome, salaryIn: last.salaryIn, spent: last.totalExpense });
  if (income) {
    const currentIncome = money(income.amount);
    const burnRate = Math.round((currentExpense / currentIncome) * 100);
    if (burnRate >= 85) {
      insights.push({
        id: "income_burn_rate",
        severity: "warning",
        title: "الصرف الشهر اللي فات قرّب من الدخل أو عدّاه",
        body: `مصاريف ${last.month} وصلت ${burnRate}% من الدخل. حاول تسيب جزء للطوارئ.`,
        facts: [
          fact("income_burn_rate:expense", "total_expense", currentExpense),
          fact("income_burn_rate:income", "total_income", currentIncome),
          fact("income_burn_rate:percent", "burn_rate_percent", burnRate),
        ],
      });
    }
  }

  if (income?.source === "recorded" && currentNet > 0) {
    const currentIncome = money(income.amount);
    const savingsRate = Math.round((currentNet / currentIncome) * 100);
    if (savingsRate > 15) {
      insights.push({
        id: "positive_net_flow",
        severity: "positive",
        title: "فاض من دخل الشهر اللي فات",
        body: `فاض من دخل ${last.month} حوالي ${currentNet} جنيه. ممكن تحط جزء منه في هدف.`,
        facts: [
          fact("positive_net_flow:net", "net_flow", currentNet),
          fact("positive_net_flow:savings_rate", "savings_rate_percent", savingsRate),
        ],
      });
    }
  }

  return insights.map((item) => ({
    ...item,
    artifact: insightArtifact(item),
  }));
}

export async function getProactiveInsights(user: { userId: number; userType: string }, now = new Date()): Promise<ProactiveInsight[]> {
  const profile = await getProfileSnapshot(user);
  const ctx = { userId: user.userId, userType: user.userType, salaryDay: profile.salaryDay, referenceDate: now };
  const [last, first] = await Promise.all([getFinanceSummary(ctx, { period: "previous_month" }), firstRecordedDay(ctx)]);
  // A cached answer comes back from JSON with its dates as text.
  const start = businessDateKey(new Date(last.period.startDate));
  if (!first || first > start) return [];
  const month = start.slice(0, 7);
  const before = await getFinanceSummary(ctx, { period: "current_month", month: shiftMonthKey(month, -1) });
  const beforeStart = businessDateKey(new Date(before.period.startDate));
  const closed = (key: string, summary: typeof last): ClosedMonth => ({ month: key, totalIncome: summary.totalIncome, totalExpense: summary.totalExpense });
  const salaryIn = await salaryInMonth(ctx, { period: "previous_month" }, last.totalIncome, profile.monthlyIncome);
  return buildProactiveInsights({ ...closed(month, last), salaryIn }, first <= beforeStart ? closed(beforeStart.slice(0, 7), before) : null, profile.monthlyIncome);
}
