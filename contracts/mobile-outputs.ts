/**
 * Declared Zod output contracts for the tRPC procedures the Flutter mobile app reads.
 *
 * Each procedure attaches its schema with `.output(...)` in its router so TypeScript (`tsc -b`) and runtime tRPC
 * validation fail whenever a field the mobile app reads is renamed, removed or given the wrong type.
 * `scripts/atlas/emit/dart.ts` generates typed Dart DTO classes with strict `fromJson` decoders from `MOBILE_DTO_SCHEMAS`
 * into `mobile/packages/smartspend_api/lib/src/generated/contracts.g.dart`.
 */
import { z } from "zod";
import {
  ledgerBundleSchema,
  ledgerEntryOutputSchema,
  ledgerPageOutputSchema,
  moneyDecimalSchema,
  moneyNumberSchema,
  moneyValueSchema,
  parsedPurposeLabelsSchema,
  searchPageOutputSchema,
  wireDateSchema,
} from "./ledger-entry";

// ─── Ledger & Stats ───

export const monthSummaryOutputSchema = z.object({
  totalIncome: moneyNumberSchema,
  totalExpense: moneyNumberSchema,
  totalTransfers: moneyNumberSchema.optional(),
  totalInvestments: moneyNumberSchema.optional(),
  netFlow: moneyNumberSchema.optional(),
  count: z.number().int(),
  ledgerVersion: z.number().int().nullable().optional(),
});

export const categoryPreviewOutputSchema = z.object({
  amount: moneyNumberSchema,
  category: z.string(),
  subCategory: z.string(),
  itemCount: z.number().int(),
});

export const categorySelectorSchema = z.object({
  kind: z.string(),
  id: z.string().optional(),
  name: z.string().optional(),
});

export const categoryAmountOutputSchema = z.object({
  name: z.string(),
  value: moneyNumberSchema,
  count: z.number().int().optional(),
  prevValue: z.number().optional().describe("smartspend:webOnly"),
  changePercent: z.number().nullable().optional().describe("smartspend:webOnly"),
  category: categorySelectorSchema.nullable().optional(),
});

export const dayTrendPointOutputSchema = z.object({
  date: z.string(),
  amount: moneyNumberSchema,
  income: moneyNumberSchema.optional(),
});

export const weekdayTrendPointOutputSchema = z.object({
  name: z.string(),
  amount: moneyNumberSchema,
});

export const monthStatsComparisonOutputSchema = z.object({
  days: z.number().int().nullable().optional(),
  current: moneyNumberSchema.optional(),
  previous: moneyNumberSchema.optional(),
  changePercent: z.number().nullable().optional().describe("smartspend:webOnly"),
});

export const topSpendingDayOutputSchema = z.object({
  date: z.string().nullable().optional(),
  amount: moneyNumberSchema.nullable().optional(),
});

export const mostRecurringExpenseOutputSchema = z.object({
  name: z.string().nullable().optional(),
  count: z.number().int().nullable().optional(),
});

export const behavioralInsightsOutputSchema = z.object({
  expenseChangePercent: z.number().nullable().optional(),
  incomeChangePercent: z.number().nullable().optional(),
  spendingIncreased: z.boolean().nullable().optional(),
  comparison: monthStatsComparisonOutputSchema.nullable().optional(),
  topSpendingDay: topSpendingDayOutputSchema.nullable().optional(),
  mostRecurringExpense: mostRecurringExpenseOutputSchema.nullable().optional(),
  personality: z.unknown().optional().describe("smartspend:webOnly"),
});

export const previousMonthStatsOutputSchema = z.object({
  totalExpense: moneyNumberSchema,
  totalIncome: moneyNumberSchema.optional(),
  netFlow: moneyNumberSchema.optional(),
});

export const comparativeAnalysisOutputSchema = z.object({
  previousMonth: previousMonthStatsOutputSchema.nullable().optional(),
});

export const monthStatsOutputSchema = z.object({
  totalExpense: moneyNumberSchema,
  totalIncome: moneyNumberSchema,
  dailyAverage: moneyNumberSchema,
  totalTxnCount: z.number().int().optional(),
  count: z.number().int().optional(),
  automatedExpense: moneyNumberSchema.optional(),
  automatedIncome: moneyNumberSchema.optional(),
  netFlow: moneyNumberSchema.optional(),
  firstEntryMonth: z.string().nullable().optional(),
  categoryBreakdown: z.array(categoryAmountOutputSchema).describe("smartspend:dartOptional"),
  purposeBreakdown: z.array(categoryAmountOutputSchema).optional(),
  dayTrend: z.array(dayTrendPointOutputSchema).describe("smartspend:dartOptional"),
  dayOfWeekTrend: z.array(weekdayTrendPointOutputSchema).describe("smartspend:dartOptional"),
  behavioralInsights: behavioralInsightsOutputSchema.nullable().optional(),
  comparativeAnalysis: comparativeAnalysisOutputSchema.nullable().optional(),
  structuredMonthlyBreakdown: z.unknown().optional().describe("smartspend:webOnly"),
  purposePeriod: z.unknown().optional().describe("smartspend:webOnly"),
  subCategoryBreakdown: z.unknown().optional().describe("smartspend:webOnly"),
  topCategories: z.unknown().optional().describe("smartspend:webOnly"),
  highestDay: z.unknown().optional().describe("smartspend:webOnly"),
  weekBreakdown: z.unknown().optional().describe("smartspend:webOnly"),
  hourTrend: z.unknown().optional().describe("smartspend:webOnly"),
  hierarchicalBreakdown: z.unknown().optional().describe("smartspend:webOnly"),
  familyBreakdown: z.unknown().optional().describe("smartspend:webOnly"),
  recurringBreakdown: z.unknown().optional().describe("smartspend:webOnly"),
  items: z.unknown().optional().describe("smartspend:webOnly"),
});

export const yearlyMonthPointOutputSchema = z.object({
  month: z.string(),
  monthKey: z.string(),
  amount: moneyNumberSchema,
  hasData: z.boolean(),
});

export const yearlyStatsOutputSchema = z.object({
  totalExpense: moneyNumberSchema,
  totalIncome: moneyNumberSchema,
  netFlow: moneyNumberSchema,
  count: z.number().int(),
  monthlyData: z.array(yearlyMonthPointOutputSchema),
});

export const debtBalanceOutputSchema = z.object({
  contactId: z.number().int().nullable(),
  name: z.string(),
  balance: moneyNumberSchema,
  lent: moneyNumberSchema,
  received: moneyNumberSchema,
  count: z.number().int(),
  lastDate: wireDateSchema.describe("smartspend:wireDate|smartspend:dartOptional"),
  note: z.string().nullable().optional(),
  expenseId: z.number().int().nullable().optional(),
  fromCommitments: moneyNumberSchema.optional(),
});

export const gam3eyaStandingOutputSchema = z.object({
  paid: moneyNumberSchema,
  received: moneyNumberSchema,
  held: moneyNumberSchema,
  installments: z.number().int(),
});

export const debtsSummaryOutputSchema = z.object({
  balances: z.array(debtBalanceOutputSchema),
  gam3eya: gam3eyaStandingOutputSchema.describe("smartspend:webOnly"),
  owedToYou: moneyNumberSchema,
  youOwe: moneyNumberSchema,
});

// ─── Commitments ───

export const catalogBrandOutputSchema = z.object({
  slug: z.string(),
  name: z.string(),
  nameAr: z.string(),
  brandColor: z.string().nullable().optional(),
  logoUrl: z.string().nullable().optional(),
  cycle: z.string().optional(),
  group: z.string().optional(),
  aliases: z.array(z.string()).optional(),
});

export const linkedPaymentExpenseOutputSchema = z.object({
  id: z.number().int(),
  amount: moneyNumberSchema,
  date: wireDateSchema.nullable().optional(),
  description: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
});

export const linkedPaymentOutputSchema = z.object({
  id: z.number().int(),
  amount: moneyNumberSchema,
  source: z.string(),
  matchedBy: z.string(),
  expense: linkedPaymentExpenseOutputSchema.nullable().optional(),
});

export const dueDateOutputSchema = z.object({
  cashflowId: z.number().int(),
  dueDay: z.string(),
  day: z.string().nullable().optional(),
  effectiveDay: z.string().nullable().optional(),
  title: z.string(),
  kind: z.string(),
  direction: z.enum(["in", "out"]),
  certainty: z.enum(["confirmed", "estimated"]).optional().describe("smartspend:webOnly"),
  contactId: z.number().int().nullable().optional().describe("smartspend:webOnly"),
  contactName: z.string().nullable().optional().describe("smartspend:webOnly"),
  status: z.enum(["paid", "partial", "due", "overdue", "unconfirmed", "skipped"]),
  amount: moneyNumberSchema.nullable(),
  paid: moneyNumberSchema,
  remaining: moneyNumberSchema.nullable(),
  number: z.number().int().nullable().optional(),
  total: z.number().int().nullable().optional(),
  label: z.string().nullable().optional(),
  estimated: z.boolean().optional(),
  undated: z.boolean().optional(),
  shape: z.string().nullable().optional().describe("smartspend:webOnly"),
  key: z.string().nullable().optional(),
  settlements: z.array(linkedPaymentOutputSchema).optional(),
  catalogSlug: z.string().nullable().optional(),
  brandColor: z.string().nullable().optional(),
  logoUrl: z.string().nullable().optional(),
});

export const commitmentProgressOutputSchema = z.object({
  paidCount: z.number().int().nullable().optional(),
  totalCount: z.number().int().nullable().optional(),
  remainingAmount: moneyNumberSchema.nullable().optional(),
  paidAmount: moneyNumberSchema,
  next: dueDateOutputSchema.nullable().optional(),
  lastDay: z.string().nullable().optional(),
  overdue: z.number().int(),
});

export const commitmentPayoutOutputSchema = z.object({
  id: z.number().int().optional(),
  dueDay: z.string().nullable().optional(),
  amount: moneyNumberSchema.nullable().optional(),
  status: z.string().nullable().optional(),
});

export const commitmentScheduleItemOutputSchema = z.object({
  dueDay: z.string(),
  amount: moneyValueSchema.nullable().optional(),
  label: z.string().nullable().optional(),
});

export const commitmentFilingOutputSchema = z.object({
  type: z.string().optional(),
  category: z.string().nullable().optional(),
  subCategory: z.string().nullable().optional(),
});

export const commitmentOutputSchema = z.object({
  id: z.number().int(),
  kind: z.string(),
  shape: z.string(),
  direction: z.string(),
  title: z.string(),
  amount: moneyValueSchema.nullable().optional(),
  amountVaries: z.boolean().nullable().optional(),
  estimatedAmount: moneyNumberSchema.nullable().optional(),
  recurrence: z.string().optional(),
  intervalCount: z.number().int().nullable().optional(),
  startDay: z.string().nullable().optional(),
  endDay: z.string().nullable().optional(),
  occurrenceCount: z.number().int().nullable().optional(),
  totalAmount: moneyValueSchema.nullable().optional(),
  provider: z.string().nullable().optional(),
  contactName: z.string().nullable().optional(),
  beneficiaryName: z.string().nullable().optional(),
  paymentMethod: z.string().nullable().optional(),
  gam3eyaTurn: z.number().int().nullable().optional(),
  status: z.string().optional(),
  remindDaysBefore: z.number().int().nullable().optional(),
  remindHour: z.number().int().nullable().optional(),
  remindersEnabled: z.boolean().optional(),
  catalog: catalogBrandOutputSchema.nullable().optional(),
  sayHint: z.string().nullable().optional(),
  progress: commitmentProgressOutputSchema,
  payout: commitmentPayoutOutputSchema.nullable().optional(),
  payouts: z.array(commitmentPayoutOutputSchema).optional().describe("smartspend:webOnly"),
  items: z.array(commitmentScheduleItemOutputSchema).optional(),
  filing: commitmentFilingOutputSchema.nullable().optional(),
});

export const commitmentsSummaryOutputSchema = z.object({
  dueThisMonth: moneyNumberSchema,
  paidThisMonth: moneyNumberSchema,
  leftThisMonth: moneyNumberSchema,
  overdue: z.number().int(),
  installmentsLeft: moneyNumberSchema,
});

export const commitmentsOverviewOutputSchema = z.object({
  today: z.string(),
  items: z.array(commitmentOutputSchema),
  due: z.array(dueDateOutputSchema),
  summary: commitmentsSummaryOutputSchema,
});

export const commitmentDetailOutputSchema = z.object({
  today: z.string(),
  commitment: commitmentOutputSchema,
  dates: z.array(dueDateOutputSchema),
});

export const possiblePaymentOutputSchema = z.object({
  id: z.number().int(),
  amount: moneyNumberSchema,
  category: z.string(),
  description: z.string().nullable().optional(),
  date: wireDateSchema.nullable().optional(),
});

export const linkCandidateOutputSchema = z.object({
  cashflowId: z.number().int(),
  title: z.string(),
  dueDay: z.string(),
  amount: moneyNumberSchema.nullable().optional(),
});

export const priceChangeOutputSchema = z.object({
  from: moneyNumberSchema,
  to: moneyNumberSchema,
});

export const commitmentLinkOutputSchema = z.object({
  expenseId: z.number().int(),
  status: z.string(),
  cashflowId: z.number().int().nullable().optional(),
  title: z.string().nullable().optional(),
  number: z.number().int().nullable().optional(),
  total: z.number().int().nullable().optional(),
  remainingAmount: moneyNumberSchema.nullable().optional(),
  settlementIds: z.array(z.number().int()).optional(),
  questionKey: z.string().nullable().optional(),
  candidates: z.array(linkCandidateOutputSchema).optional(),
  priceChange: priceChangeOutputSchema.nullable().optional(),
});

export const linkQuestionExpenseOutputSchema = z.object({
  id: z.number().int().optional(),
  amount: moneyNumberSchema,
  description: z.string().nullable().optional(),
  date: wireDateSchema.nullable().optional(),
});

export const linkQuestionOutputSchema = z.object({
  key: z.string(),
  expense: linkQuestionExpenseOutputSchema,
  candidates: z.array(linkCandidateOutputSchema),
});

export const commitmentQuestionsOutputSchema = z.object({
  today: z.string().optional(),
  dueChecks: z.array(dueDateOutputSchema),
  links: z.array(linkQuestionOutputSchema),
});

export const sentenceCommitmentOutputSchema = z.object({
  cashflowId: z.number().int(),
  title: z.string(),
  dueDay: z.string(),
  amount: moneyNumberSchema.nullable().optional(),
  number: z.number().int().nullable().optional(),
  total: z.number().int().nullable().optional(),
});

export const commitmentsDefaultsOutputSchema = z.object({
  remindDaysBefore: z.number().int(),
  remindHour: z.number().int(),
});

// ─── Wallets ───

export const walletOutputSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  provider: z.string(),
  balance: moneyDecimalSchema,
  currentBalance: moneyNumberSchema.nullable().optional(),
  balanceMoved: moneyNumberSchema.optional(),
  lastFourDigits: z.string().nullable().optional(),
  balanceObservedAt: wireDateSchema.nullable().optional(),
  balanceSource: z.string().nullable().optional().describe("smartspend:webOnly"),
  balanceKind: z.string().optional(),
  cashBalanceIncluded: z.boolean().optional(),
  captureSourceSlug: z.string().nullable().optional(),
  captureMark: z.string().nullable().optional(),
  captureSender: z.string().nullable().optional(),
  extraDigits: z.array(z.string()).optional(),
  fromMessages: z.string().nullable().optional(),
  creditLimit: moneyNumberSchema.nullable().optional(),
  creditPosition: z.boolean().optional(),
  owed: moneyNumberSchema.nullable().optional(),
  available: moneyNumberSchema.nullable().optional(),
});

export const walletMonthOutputSchema = z.object({
  month: z.string().optional(),
  moneyIn: moneyNumberSchema,
  moneyOut: moneyNumberSchema,
  count: z.number().int(),
});

// ─── Coach / Calendar ───

export const planStepOutputSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  kind: z.string().optional().describe("smartspend:webOnly"),
  status: z.string(),
  dueDay: z.string().nullable().optional().describe("smartspend:webOnly"),
  doneAt: z.string().nullable().optional().describe("smartspend:webOnly"),
  doneEvidence: z.string().nullable().optional().describe("smartspend:webOnly"),
  reminderStatus: z.string().nullable().optional(),
  remindAt: z.string().nullable().optional(),
});

export const planEvidenceOutputSchema = z.object({
  label: z.string(),
  value: z.number(),
  period: z.string().optional(),
});

export const activePlanOutputSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  goal: z.string().nullable(),
  status: z.string().optional().describe("smartspend:webOnly"),
  revision: z.number().int().optional().describe("smartspend:webOnly"),
  reviewDay: z.string().nullable(),
  acceptedAt: z.string().nullable(),
  evidence: z.array(planEvidenceOutputSchema).describe("smartspend:webOnly"),
  steps: z.array(planStepOutputSchema),
});

export const cashPositionWalletsOutputSchema = z.object({
  total: moneyNumberSchema,
  count: z.number().int(),
  known: z.number().int().optional().describe("smartspend:webOnly"),
  oldestObservedDay: z.string().nullable().optional().describe("smartspend:webOnly"),
  unknownAge: z.number().int().optional(),
});

export const titledItemOutputSchema = z.object({
  title: z.string(),
});

export const cashPositionOutputSchema = z.object({
  today: z.string().optional().describe("smartspend:webOnly"),
  untilIsPayday: z.boolean(),
  until: z.string(),
  days: z.number().int(),
  wallets: cashPositionWalletsOutputSchema,
  duesKnown: moneyNumberSchema,
  freeBeforeIncome: moneyNumberSchema.nullable(),
  freeWithConfirmedIncome: moneyNumberSchema.nullable().optional().describe("smartspend:webOnly"),
  unmarked: z.array(z.unknown()).optional(),
  duesUnconfirmed: z.array(z.unknown()).optional().describe("smartspend:webOnly"),
  duesUnknownAmount: z.array(titledItemOutputSchema).describe("smartspend:dartOptional"),
  undated: z.array(titledItemOutputSchema).describe("smartspend:dartOptional"),
  incomeConfirmed: moneyNumberSchema,
  incomeEstimated: moneyNumberSchema,
});

export const coachSettlementOutputSchema = z.object({
  id: z.number().int(),
  source: z.string(),
  cashflowId: z.number().int(),
  dueDay: z.string(),
  amount: moneyDecimalSchema,
  expenseId: z.number().int().nullable(),
  closesDue: z.boolean().describe("smartspend:dartOptional"),
});

export const coachOverviewOutputSchema = z.object({
  today: z.string(),
  position: cashPositionOutputSchema,
  due: z.array(dueDateOutputSchema),
  schedules: z.array(z.unknown()).optional().describe("smartspend:webOnly"),
  settlements: z.array(coachSettlementOutputSchema).describe("smartspend:dartOptional"),
  plan: activePlanOutputSchema.nullable(),
});

// ─── Budgets, Goals, Contacts, Capture Activity ───

export const budgetStatusOutputSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  category: z.string().nullable(),
  purposeCategoryId: z.string().nullable(),
  purposeCategory: z.string().nullable(),
  monthlyLimit: moneyDecimalSchema,
  periodStartDay: z.number().int().describe("smartspend:dartOptional"),
  linkedGoalId: z.number().int().nullable(),
  alertThresholdPercent: z.number().int().describe("smartspend:dartOptional"),
  status: z.string().describe("smartspend:dartOptional"),
  currentSpent: moneyNumberSchema,
  percentage: z.number().int(),
  isExceeded: z.boolean(),
  isNearLimit: z.boolean(),
  cycleStart: wireDateSchema.describe("smartspend:wireDate|smartspend:dartOptional"),
  cycleEnd: wireDateSchema.describe("smartspend:wireDate|smartspend:dartOptional"),
});

export const budgetListOutputSchema = z.object({
  budgets: z.array(budgetStatusOutputSchema),
});

export const goalOutputSchema = z.object({
  id: z.number().int(),
  title: z.string(),
  description: z.string().nullable(),
  targetAmount: moneyDecimalSchema.nullable(),
  targetDate: wireDateSchema.nullable(),
  status: z.string(),
  savedAmount: moneyNumberSchema,
  remainingAmount: moneyNumberSchema.nullable(),
  monthlyNeeded: moneyNumberSchema.nullable(),
  aiPlan: z.unknown().nullable().optional(),
  lastAnalyzedAt: wireDateSchema.nullable().optional(),
  createdAt: wireDateSchema.nullable().optional(),
});

export const goalsListOutputSchema = z.object({
  goals: z.array(goalOutputSchema),
  isPro: z.boolean(),
  upsell: z.unknown().nullable().optional(),
});

export const contactSummaryOutputSchema = z.object({
  id: z.number().int(),
  name: z.string(),
  relation: z.string().nullable(),
  contactType: z.string().describe("smartspend:webOnly"),
  businessId: z.number().int().nullable().describe("smartspend:webOnly"),
  isSilenced: z.boolean().nullable().describe("smartspend:webOnly"),
  transactionCount: z.number().int().describe("smartspend:dartOptional"),
  createdAt: wireDateSchema.describe("smartspend:webOnly"),
});

export const contactListOutputSchema = z.object({
  contacts: z.array(contactSummaryOutputSchema),
});

export const bilingualNameOutputSchema = z.object({
  ar: z.string(),
  en: z.string(),
});

export const captureActivityItemOutputSchema = z.object({
  key: z.string(),
  state: z.string(),
  eventId: z.number().int().nullable().optional(),
  expenseId: z.number().int().nullable().optional(),
  amountEgp: moneyNumberSchema.nullable(),
  canUndo: z.boolean().describe("smartspend:dartOptional"),
  reason: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  walletId: z.number().int().nullable().optional(),
  source: z.string().nullable().optional(),
  sourceName: bilingualNameOutputSchema.nullable().optional(),
  kind: z.string().nullable().optional(),
  at: wireDateSchema.nullable().optional(),
  needsPurpose: z.boolean().optional(),
  needsWallet: z.boolean().optional(),
  needsOwnPair: z.boolean().optional(),
  needsSameCheck: z.boolean().optional(),
});

/**
 * Named DTO schemas emitted by `scripts/atlas/emit/dart.ts` into
 * `mobile/packages/smartspend_api/lib/src/generated/contracts.g.dart`.
 */
export const MOBILE_DTO_SCHEMAS = {
  ParsedPurposeLabelsDto: parsedPurposeLabelsSchema,
  LedgerBundleDto: ledgerBundleSchema,
  LedgerEntryDto: ledgerEntryOutputSchema,
  LedgerPageDto: ledgerPageOutputSchema,
  SearchPageDto: searchPageOutputSchema,
  MonthSummaryDto: monthSummaryOutputSchema,
  CategoryPreviewDto: categoryPreviewOutputSchema,
  CategorySelectorDto: categorySelectorSchema,
  CategoryAmountDto: categoryAmountOutputSchema,
  DayTrendPointDto: dayTrendPointOutputSchema,
  WeekdayTrendPointDto: weekdayTrendPointOutputSchema,
  MonthStatsComparisonDto: monthStatsComparisonOutputSchema,
  TopSpendingDayDto: topSpendingDayOutputSchema,
  MostRecurringExpenseDto: mostRecurringExpenseOutputSchema,
  BehavioralInsightsDto: behavioralInsightsOutputSchema,
  PreviousMonthStatsDto: previousMonthStatsOutputSchema,
  ComparativeAnalysisDto: comparativeAnalysisOutputSchema,
  MonthStatsDto: monthStatsOutputSchema,
  YearlyMonthPointDto: yearlyMonthPointOutputSchema,
  YearlyStatsDto: yearlyStatsOutputSchema,
  DebtBalanceDto: debtBalanceOutputSchema,
  DebtsSummaryDto: debtsSummaryOutputSchema,
  CatalogBrandDto: catalogBrandOutputSchema,
  LinkedPaymentExpenseDto: linkedPaymentExpenseOutputSchema,
  LinkedPaymentDto: linkedPaymentOutputSchema,
  DueDateDto: dueDateOutputSchema,
  CommitmentProgressDto: commitmentProgressOutputSchema,
  CommitmentPayoutDto: commitmentPayoutOutputSchema,
  CommitmentScheduleItemDto: commitmentScheduleItemOutputSchema,
  CommitmentFilingDto: commitmentFilingOutputSchema,
  CommitmentDto: commitmentOutputSchema,
  CommitmentsSummaryDto: commitmentsSummaryOutputSchema,
  CommitmentsOverviewDto: commitmentsOverviewOutputSchema,
  CommitmentDetailDto: commitmentDetailOutputSchema,
  PossiblePaymentDto: possiblePaymentOutputSchema,
  LinkCandidateDto: linkCandidateOutputSchema,
  PriceChangeDto: priceChangeOutputSchema,
  CommitmentLinkDto: commitmentLinkOutputSchema,
  LinkQuestionExpenseDto: linkQuestionExpenseOutputSchema,
  LinkQuestionDto: linkQuestionOutputSchema,
  CommitmentQuestionsDto: commitmentQuestionsOutputSchema,
  SentenceCommitmentDto: sentenceCommitmentOutputSchema,
  CommitmentsDefaultsDto: commitmentsDefaultsOutputSchema,
  WalletDto: walletOutputSchema,
  WalletMonthDto: walletMonthOutputSchema,
  PlanStepDto: planStepOutputSchema,
  ActivePlanDto: activePlanOutputSchema,
  CashPositionWalletsDto: cashPositionWalletsOutputSchema,
  TitledItemDto: titledItemOutputSchema,
  CashPositionDto: cashPositionOutputSchema,
  CoachSettlementDto: coachSettlementOutputSchema,
  CoachOverviewDto: coachOverviewOutputSchema,
  BudgetStatusDto: budgetStatusOutputSchema,
  BudgetListDto: budgetListOutputSchema,
  GoalDto: goalOutputSchema,
  GoalsListDto: goalsListOutputSchema,
  ContactSummaryDto: contactSummaryOutputSchema,
  ContactListDto: contactListOutputSchema,
  BilingualNameDto: bilingualNameOutputSchema,
  CaptureActivityItemDto: captureActivityItemOutputSchema,
} as const;

/** Procedure paths whose routers enforce these output schemas via `.output(...)`. */
export const MOBILE_OUTPUT_PROCEDURES = {
  "expense.list": "LedgerPageDto",
  "expense.getById": "LedgerEntryDto",
  "expense.searchTransactions": "SearchPageDto",
  "expense.byClientRequestIds": "List<LedgerEntryDto>",
  "expense.getMonthSummary": "MonthSummaryDto",
  "expense.getMonthlyStats": "MonthStatsDto",
  "expense.getYearlyStats": "YearlyStatsDto",
  "expense.getDebtBalances": "DebtsSummaryDto",
  "expense.previewCategory": "CategoryPreviewDto",
  "commitments.overview": "CommitmentsOverviewDto",
  "commitments.detail": "CommitmentDetailDto",
  "commitments.month": "List<DueDateDto>",
  "commitments.subscriptions": "List<CatalogBrandDto>",
  "commitments.defaults": "CommitmentsDefaultsDto",
  "commitments.paymentsFor": "List<PossiblePaymentDto>",
  "commitments.questions": "CommitmentQuestionsDto",
  "commitments.linksFor": "List<CommitmentLinkDto>",
  "commitments.forSentence": "SentenceCommitmentDto",
  "wallet.getWallets": "List<WalletDto>",
  "wallet.getWalletMonth": "WalletMonthDto",
  "wallet.getWalletTransactions": "LedgerPageDto",
  "coach.overview": "CoachOverviewDto",
  "budget.list": "BudgetListDto",
  "goals.list": "GoalsListDto",
  "profile.listContacts": "ContactListDto",
  "capture.activity": "List<CaptureActivityItemDto>",
} as const;
