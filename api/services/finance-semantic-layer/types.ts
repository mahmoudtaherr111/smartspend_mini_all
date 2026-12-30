import type { PeriodHint } from "../ai-kernel/types";

export type FinancePeriodKind = PeriodHint | "salary_cycle";

export type FinanceGranularity =
  | "day"
  | "week"
  | "month"
  | "category"
  | "sub_category"
  | "merchant"
  | "payment_method";

export interface FinanceContext {
  userId: number;
  userType: string;
  salaryDay?: number | null;
  referenceDate?: Date;
  /**
   * Read one business's own ledger instead of the personal one. The caller has checked that the business is this
   * user's and that their plan has the business feature; absent or null is the personal ledger.
   */
  businessId?: number | null;
}

export interface FinancePeriodInput {
  period?: FinancePeriodKind;
  comparePeriod?: FinancePeriodKind;
  month?: string;
  startDate?: Date | string;
  endDate?: Date | string;
}

export interface ResolvedFinancePeriod {
  kind: FinancePeriodKind;
  key: string;
  label: string;
  startDate: Date;
  endDate: Date;
  salaryDay: number;
  daysElapsed: number;
  daysTotal: number;
  isSalaryCycle: boolean;
}

export interface FinanceSummary {
  period: ResolvedFinancePeriod;
  totalIncome: number;
  totalExpense: number;
  totalTransfers: number;
  totalInvestments: number;
  netFlow: number;
  transactionCount: number;
  expenseCount: number;
  incomeCount: number;
  dailyAverageExpense: number;
}

export interface FinancePeriodComparison {
  current: FinanceSummary;
  previous: FinanceSummary;
  expenseDifference: number;
  expenseChangePercent: number | null;
  incomeDifference: number;
  incomeChangePercent: number | null;
  netFlowDifference: number;
}

export interface FinanceCategoryTotal {
  period: ResolvedFinancePeriod;
  category: string;
  aliases: string[];
  totalExpense: number;
  totalIncome: number;
  transactionCount: number;
  topSubCategories: Array<{
    name: string;
    amount: number;
    count: number;
  }>;
  /** The period held more entries than one read takes (ROW_LIMIT): only the newest were counted. */
  partial?: boolean;
}

export interface FinancePersonTotal {
  period: ResolvedFinancePeriod;
  contactId: number;
  name: string;
  relation?: string | null;
  /** Spending linked to the person (refunds from them net it). */
  totalExpense: number;
  /** Income linked to the person: what they paid the user. */
  totalIncome: number;
  expenseCount: number;
  incomeCount: number;
  transactionCount: number;
  /** The period held more entries than one read takes (ROW_LIMIT): only the newest were counted. */
  partial?: boolean;
}

/** Spending whose shop, description or words hold a text ("طلبات"), over the whole period. */
export interface FinanceTextTotal {
  period: ResolvedFinancePeriod;
  text: string;
  totalExpense: number;
  transactionCount: number;
  /** The places it matched, largest first. */
  places: Array<{ name: string; amount: number; count: number }>;
  /** The period held more rows than one read takes (ROW_LIMIT): the newest were counted. */
  partial?: true;
  /**
   * The text matched nothing as written, so the closest word of the user's own records was used (one or two letters
   * apart: "طلابات" for "طلبات"); the answer must say which word was counted.
   */
  matchedAs?: string;
}

export interface FinanceClassificationTrace {
  transaction: FinanceTransactionFact;
  classificationLogId?: number | null;
  parsedBy?: string | null;
  decision?: string | null;
  confidence?: number | null;
  modelUsed?: string | null;
}

export interface FinanceBreakdownItem {
  name: string;
  amount: number;
  count: number;
  percent: number;
}

export interface FinanceBreakdown {
  period: ResolvedFinancePeriod;
  granularity: FinanceGranularity;
  totalExpense: number;
  items: FinanceBreakdownItem[];
  /** The period held more entries than one read takes (ROW_LIMIT): only the newest were counted. */
  partial?: boolean;
}

export interface FinanceTransactionFact {
  id: number;
  type: string;
  amount: number;
  category: string;
  subCategory?: string | null;
  description?: string | null;
  paymentMethod?: string | null;
  placeHint?: string | null;
  source?: string | null;
  date: string;
  /** The period held more rows than one read takes (ROW_LIMIT): older matches may be missing. */
  partial?: boolean;
}

export interface FinanceWalletSummary {
  totalBalance: number;
  walletCount: number;
  wallets: Array<{
    id: number;
    name: string;
    provider: string;
    balance: number;
      balanceKind?: string;
      cashBalanceIncluded?: boolean;
      /** A credit card's balance: what it owes, negated (decision 0069), or the credit still available (older ones). */
      creditMeaning?: "owed" | "available" | null;
    lastFourDigits?: string | null;
    /** The Cairo day the balance was last given; null when it was saved before this was kept (unknown age). */
    observedDay: string | null;
    /** user | assistant | null (unknown) */
    source: string | null;
  }>;
}

export interface FinanceTransactionsResult {
  period: ResolvedFinancePeriod;
  /** Every row of the period that passes all the filters, counted before `limit` cuts the list. */
  totalMatched: number;
  returned: number;
  transactions: FinanceTransactionFact[];
  /** The period held more rows than one read takes (ROW_LIMIT): older matches may be missing. */
  partial?: true;
}

export interface FinanceGoalProgress {
  goals: Array<{
    id: number;
    title: string;
    status: string;
    targetAmount: number;
    targetDate?: string | null;
    /** Money the person said they put aside, what is left to reach the target, and what that asks of each month. */
    savedAmount: number;
    remainingAmount: number | null;
    monthlyNeeded: number | null;
    /** What a month leaves; null when the records cannot tell yet. */
    estimatedMonthlyCapacity: number | null;
    estimatedMonthsNeeded?: number | null;
  }>;
}

export interface FinanceChartPoint {
  label: string;
  value: number;
  count: number;
  [seriesKey: string]: string | number;
}

export interface FinanceChartData {
  period: ResolvedFinancePeriod;
  granularity: FinanceGranularity;
  points: FinanceChartPoint[];
  series?: Array<{
    key: string;
    label: string;
    unit?: string;
  }>;
}

export interface FinanceProfileSnapshot {
  monthlyIncome: number | null;
  financialGoal: string | null;
  financialPersonality: string | null;
  salaryDay: number;
}

export interface FinanceResolverResult {
  facts: import("../ai-kernel/types").ResolvedFact[];
  artifacts: import("../ai-kernel/types").Artifact[];
  errors: string[];
  cacheHits: string[];
}

export interface FinanceComparisonDriver {
  category: string;
  type: "category" | "merchant";
  currentAmount: number;
  previousAmount: number;
  difference: number;
  changePercent: number | null;
  direction: "up" | "down" | "stable";
}

export interface FinanceBusinessCashflow {
  period: string;
  totalIncome: number;
  totalExpense: number;
  netFlow: number;
  topExpenseCategories: Array<{ category: string; amount: number }>;
  topIncomeCategories: Array<{ category: string; amount: number }>;
  dailyAverageExpense: number;
  projectedMonthEnd: number;
  suggestedWeeklyPlan: string[];
}

export interface FinanceCategoryInclusion {
  category: string;
  merchants: string[];
  sampleTransactions: Array<{ description: string; amount: number; date: string }>;
  ruleExplanation: string;
  totalMatched: number;
}

export interface FinanceGoalFeasibility {
  /** What a month leaves, negative for a deficit; null when the records cannot tell yet. */
  monthlyCapacity: number | null;
  targetAmount: number;
  estimatedMonths: number | null;
  topExpenseLevers: Array<{ category: string; amount: number; potentialSavings: number }>;
  feasibilityRating: "easy" | "moderate" | "challenging" | "unknown";
}
