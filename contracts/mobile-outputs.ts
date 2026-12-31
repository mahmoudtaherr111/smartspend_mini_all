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
  selectedPurposeSchema,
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
  count: z.number().int(),
  prevValue: z.number().optional().describe("smartspend:webOnly"),
  previous: z.number().optional().describe("smartspend:webOnly"),
  changePercent: z.number().nullable().optional().describe("smartspend:webOnly"),
  children: z.array(z.unknown()).optional().describe("smartspend:webOnly"),
  category: categorySelectorSchema.nullable().optional(),
});

export const dayTrendPointOutputSchema = z.object({
  date: z.string(),
  amount: moneyNumberSchema,
  income: moneyNumberSchema,
});

export const weekdayTrendPointOutputSchema = z.object({
  name: z.string(),
  amount: moneyNumberSchema,
});

export const monthStatsComparisonOutputSchema = z.object({
  days: z.number().int().nullable(),
  current: moneyNumberSchema,
  previous: moneyNumberSchema,
  changePercent: z.number().nullable().optional().describe("smartspend:webOnly"),
});

export const topSpendingDayOutputSchema = z.object({
  date: z.string(),
  amount: moneyNumberSchema,
});

export const mostRecurringExpenseOutputSchema = z.object({
  name: z.string(),
  count: z.number().int(),
  value: moneyNumberSchema.optional().describe("smartspend:webOnly"),
});

export const behavioralInsightsOutputSchema = z.object({
  expenseChangePercent: z.number().nullable(),
  incomeChangePercent: z.number().nullable(),
  spendingIncreased: z.boolean().nullable(),
  comparison: monthStatsComparisonOutputSchema,
  topSpendingDay: topSpendingDayOutputSchema.nullable(),
  mostRecurringExpense: mostRecurringExpenseOutputSchema.nullable(),
  personality: z.unknown().optional().describe("smartspend:webOnly"),
});

export const previousMonthStatsOutputSchema = z.object({
  totalExpense: moneyNumberSchema,
  totalIncome: moneyNumberSchema,
  netFlow: moneyNumberSchema,
});

export const categoryChangeOutputSchema = z.object({
  name: z.string(),
  current: moneyNumberSchema,
  previous: moneyNumberSchema,
  changePercent: z.number().nullable(),
});

export const comparativeAnalysisOutputSchema = z.object({
  previousMonth: previousMonthStatsOutputSchema,
  trend: z.enum(["new", "up", "down", "flat"]).describe("smartspend:webOnly"),
  categoryChanges: z.array(categoryChangeOutputSchema).describe("smartspend:webOnly"),
  subCategoryChanges: z.array(categoryChangeOutputSchema).describe("smartspend:webOnly"),
});

export const monthStatsOutputSchema = z.object({
  totalExpense: moneyNumberSchema,
  totalIncome: moneyNumberSchema,
  dailyAverage: moneyNumberSchema,
  totalTxnCount: z.number().int(),
  count: z.number().int(),
  automatedExpense: moneyNumberSchema,
  automatedIncome: moneyNumberSchema,
  netFlow: moneyNumberSchema,
  firstEntryMonth: z.string().nullable(),
  categoryBreakdown: z.array(categoryAmountOutputSchema),
  purposeBreakdown: z.array(categoryAmountOutputSchema),
  dayTrend: z.array(dayTrendPointOutputSchema),
  dayOfWeekTrend: z.array(weekdayTrendPointOutputSchema),
  behavioralInsights: behavioralInsightsOutputSchema,
  comparativeAnalysis: comparativeAnalysisOutputSchema,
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

// ─── Seasons ───

export const seasonCategorySpendingOutputSchema = z.object({
  category: z.string(),
  amount: moneyNumberSchema,
  count: z.number().int(),
});

export const previousSeasonSpendingOutputSchema = z.object({
  startDay: z.string(),
  endDay: z.string(),
  total: moneyNumberSchema,
});

export const seasonSpendingOutputSchema = z.object({
  season: z.string(),
  label: z.string(),
  startDay: z.string(),
  endDay: z.string(),
  total: moneyNumberSchema,
  count: z.number().int(),
  byCategory: z.array(seasonCategorySpendingOutputSchema),
  previous: previousSeasonSpendingOutputSchema.nullable(),
});

// ─── Commitments ───

export const catalogBrandOutputSchema = z.object({
  slug: z.string(),
  name: z.string(),
  nameAr: z.string(),
  brandColor: z.string().nullable(),
  logoUrl: z.string().nullable(),
  cycle: z.string().optional(),
  group: z.string().optional(),
  kind: z.string().optional().describe("smartspend:webOnly"),
  aliases: z.array(z.string()).optional(),
});

export const linkedPaymentExpenseOutputSchema = z.object({
  id: z.number().int(),
  amount: moneyNumberSchema,
  date: wireDateSchema.nullable(),
  description: z.string().nullable(),
  source: z.string().nullable(),
});

export const linkedPaymentOutputSchema = z.object({
  id: z.number().int(),
  amount: moneyNumberSchema,
  source: z.string(),
  matchedBy: z.string(),
  linkedAt: wireDateSchema.nullable().optional().describe("smartspend:webOnly"),
  expense: linkedPaymentExpenseOutputSchema.nullable(),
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
  paidCount: z.number().int().nullable(),
  totalCount: z.number().int().nullable(),
  remainingAmount: moneyNumberSchema.nullable(),
  paidAmount: moneyNumberSchema,
  next: dueDateOutputSchema.nullable(),
  lastDay: z.string().nullable(),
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
  amount: moneyValueSchema.nullable(),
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
  amount: moneyValueSchema.nullable(),
  amountVaries: z.boolean(),
  estimatedAmount: moneyNumberSchema.nullable(),
  recurrence: z.string(),
  intervalCount: z.number().int(),
  startDay: z.string().nullable(),
  endDay: z.string().nullable(),
  occurrenceCount: z.number().int().nullable(),
  paidBeforeCount: z.number().int().describe("smartspend:webOnly"),
  totalAmount: moneyValueSchema.nullable(),
  provider: z.string().nullable(),
  contactId: z.number().int().nullable().describe("smartspend:webOnly"),
  contactName: z.string().nullable(),
  beneficiaryContactId: z.number().int().nullable().describe("smartspend:webOnly"),
  beneficiaryName: z.string().nullable(),
  paymentMethod: z.string().nullable(),
  gam3eyaTurn: z.number().int().nullable(),
  status: z.string(),
  remindDaysBefore: z.number().int().nullable(),
  remindHour: z.number().int().nullable(),
  remindersEnabled: z.boolean(),
  catalog: catalogBrandOutputSchema.nullable(),
  sayHint: z.string().nullable(),
  progress: commitmentProgressOutputSchema,
  payout: commitmentPayoutOutputSchema.nullable().optional(),
  payouts: z.array(commitmentPayoutOutputSchema).optional().describe("smartspend:webOnly"),
  items: z.array(commitmentScheduleItemOutputSchema),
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
  description: z.string().nullable(),
  date: wireDateSchema,
  type: z.string().describe("smartspend:webOnly"),
  available: moneyNumberSchema.describe("smartspend:webOnly"),
  sameAmount: z.boolean().describe("smartspend:webOnly"),
  sharedWord: z.string().nullable().describe("smartspend:webOnly"),
});

export const linkCandidateOutputSchema = z.object({
  cashflowId: z.number().int(),
  title: z.string(),
  dueDay: z.string(),
  amount: moneyNumberSchema.nullable(),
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
  description: z.string().nullable(),
  date: wireDateSchema.nullable(),
});

export const linkQuestionOutputSchema = z.object({
  key: z.string(),
  expense: linkQuestionExpenseOutputSchema,
  candidates: z.array(linkCandidateOutputSchema),
});

export const commitmentQuestionsOutputSchema = z.object({
  today: z.string(),
  dueChecks: z.array(dueDateOutputSchema),
  links: z.array(linkQuestionOutputSchema),
});

export const sentenceCommitmentOutputSchema = z.object({
  cashflowId: z.number().int(),
  title: z.string(),
  dueDay: z.string(),
  amount: moneyNumberSchema.nullable(),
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
  currentBalance: moneyNumberSchema.nullable(),
  balanceMoved: moneyNumberSchema,
  lastFourDigits: z.string().nullable(),
  balanceObservedAt: wireDateSchema.nullable(),
  balanceSource: z.string().nullable().optional().describe("smartspend:webOnly"),
  balanceKind: z.string(),
  cashBalanceIncluded: z.boolean(),
  captureSourceSlug: z.string().nullable(),
  captureMark: z.string().nullable(),
  captureSender: z.string().nullable(),
  extraDigits: z.array(z.string()),
  fromMessages: z.string().nullable(),
  creditLimit: moneyNumberSchema.nullable(),
  creditPosition: z.boolean(),
  owed: moneyNumberSchema.nullable(),
  available: moneyNumberSchema.nullable(),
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
  target: z.record(z.string(), z.unknown()).nullable().optional().describe("smartspend:webOnly"),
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
  unknownAge: z.number().int(),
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
  occurrences: z.array(z.unknown()).optional().describe("smartspend:webOnly"),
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
  settlements: z.array(coachSettlementOutputSchema),
  plan: activePlanOutputSchema.nullable(),
});

// ─── Budgets, Goals, Contacts, Capture Activity & Smart Profile ───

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

export const notMinePastOutputSchema = z.object({
  count: z.number().int(),
  moneyOut: moneyValueSchema,
  moneyIn: moneyValueSchema,
});

export const notMinePreviewOutputSchema = z.object({
  walletId: z.number().int().nullable(),
  walletName: z.string().nullable(),
  sourceSlug: z.string().nullable(),
  sender: z.string().nullable(),
  digits: z.array(z.string()),
  mark: z.string().nullable(),
  wholeSender: z.boolean(),
  past: notMinePastOutputSchema,
});

export const smartProfileLegacyOutputSchema = z.object({
  monthlyIncome: moneyNumberSchema.nullable(),
  financialGoal: z.string().nullable(),
  financialPersonality: z.string().nullable(),
});

export const smartProfileGamificationOutputSchema = z.object({
  currentStreak: z.number().int(),
  highestStreak: z.number().int(),
});

export const smartProfileOutputSchema = z.object({
  basicInfo: z.record(z.string(), z.unknown()).describe("smartspend:webOnly"),
  financialInfo: z.record(z.string(), z.unknown()),
  lifestyleInfo: z.record(z.string(), z.unknown()).describe("smartspend:webOnly"),
  onboardingAnswers: z.record(z.string(), z.unknown()).describe("smartspend:webOnly"),
  aiInferredAttributes: z.record(z.string(), z.unknown()).describe("smartspend:webOnly"),
  preferences: z.record(z.string(), z.unknown()).describe("smartspend:webOnly"),
  avatarId: z.string().nullable().describe("smartspend:webOnly"),
  profileVersion: z.number().int().describe("smartspend:webOnly"),
  profileCompleted: z.boolean(),
  lastAiRefreshAt: wireDateSchema.nullable().describe("smartspend:webOnly"),
  legacy: smartProfileLegacyOutputSchema,
  gamification: smartProfileGamificationOutputSchema,
});

// ─── AI Parsing, Receipts & Comparisons ───

export const parsedItemOutputSchema = z.object({
  amount: moneyNumberSchema,
  type: z.enum(["expense", "income", "transfer", "investment"]),
  category: z.string(),
  subCategory: z.string().optional(),
  description: z.string().optional(),
  date: z.string().optional(),
  direction: z.enum(["incoming", "outgoing"]).optional(),
  contactId: z.number().int().nullable().optional(),
  person_mentioned: z.string().optional(),
  person_relationship: z.string().optional(),
  walletId: z.number().int().nullable().optional(),
  walletName: z.string().optional(),
  businessId: z.number().int().optional(),
  source: z.string().nullable().optional(),
  placeHint: z.string().nullable().optional(),
  paymentMethod: z.string().nullable().optional(),
  reviewReasons: z.array(z.string()).optional(),
  readingItemId: z.string().optional(),
  clientRequestId: z.string().optional(),
  purpose: selectedPurposeSchema.optional(),
  purposeLabels: parsedPurposeLabelsSchema.optional(),
  receiptMeta: z.record(z.string(), z.unknown()).optional(),
  confidence: z.number().optional().describe("smartspend:webOnly"),
  merchant: z.string().optional().describe("smartspend:webOnly"),
  currency: z.string().optional().describe("smartspend:webOnly"),
  needsReview: z.boolean().optional().describe("smartspend:webOnly"),
  parsedBy: z.enum(["rule_engine", "ai", "manual"]).optional().describe("smartspend:webOnly"),
  inferenceSource: z.enum(["synonym", "rule", "dictionary", "ai"]).optional().describe("smartspend:webOnly"),
  ambiguityFlags: z.array(z.string()).optional().describe("smartspend:webOnly"),
  confidenceBreakdown: z.unknown().optional().describe("smartspend:webOnly"),
  evidence: z.unknown().optional().describe("smartspend:webOnly"),
  sourceEventId: z.number().optional().describe("smartspend:webOnly"),
  calibration: z.unknown().optional().describe("smartspend:webOnly"),
  candidates: z.array(z.string()).optional().describe("smartspend:webOnly"),
  clause: z.string().optional().describe("smartspend:webOnly"),
  reading: z.unknown().optional().describe("smartspend:webOnly"),
});

export const understandingTraceOutputSchema = z.object({
  schemaVersion: z.number().int(),
  route: z.enum(["expense_parse", "voice_expense_parse"]),
  engine: z.string(),
  engineRole: z.string(),
  agentBoundary: z.string(),
  tools: z.array(z.string()),
  dataNeeds: z.array(z.string()),
  costPolicy: z.unknown(),
  inputChannel: z.enum(["text", "voice"]),
  provider: z.string().nullable(),
  model: z.string().nullable(),
  parsedBy: z.string(),
  decision: z.enum(["auto_save", "review", "clarify"]),
  confidence: z.number(),
  itemCount: z.number().int(),
  llmCalls: z.number().int(),
  embeddingCalls: z.number().int(),
  inputTokens: z.number().int(),
  totalTokens: z.number().int(),
  cachedTokens: z.number().int(),
  latencyMs: z.number(),
  financeContextSource: z.string(),
  hallucinationRisk: z.enum(["low", "medium", "high"]),
  routing: z.null(),
  versions: z.unknown(),
  stt: z.unknown().optional(),
});

export const parseExpenseOutputSchema = z.object({
  text: z.string(),
  items: z.array(parsedItemOutputSchema),
  model: z.string().describe("smartspend:webOnly"),
  parsedBy: z.string().describe("smartspend:webOnly"),
  alertMessage: z.string().optional(),
  decision: z.enum(["auto_save", "review", "clarify"]),
  overallConfidence: z.number().describe("smartspend:webOnly"),
  clarificationQuestion: z.string().optional(),
  askAbout: z.string().optional(),
  noticeOnly: z.literal(true).optional(),
  restateSentence: z.boolean().optional(),
  clarificationId: z.number().int().optional(),
  processingTimeMs: z.number().describe("smartspend:webOnly"),
  trace: understandingTraceOutputSchema.describe("smartspend:webOnly"),
  classificationLogId: z.number().int().optional(),
  partialReady: z.boolean().optional(),
});

export const receiptTotalsOutputSchema = z.object({
  finalTotal: moneyNumberSchema,
  subtotal: moneyNumberSchema.nullable(),
  tax: moneyNumberSchema,
  serviceCharge: moneyNumberSchema,
  deliveryFee: moneyNumberSchema,
  discount: moneyNumberSchema,
  adjustment: moneyNumberSchema,
});

export const receiptLineItemOutputSchema = z.object({
  id: z.string(),
  name: z.string(),
  quantity: z.number().nullable().optional(),
  rawAmount: moneyNumberSchema,
  allocatedAmount: moneyNumberSchema,
  category: z.string(),
  subCategory: z.string(),
  purpose: selectedPurposeSchema,
  purposeLabels: parsedPurposeLabelsSchema,
});

export const receiptCategoryGroupOutputSchema = z.object({
  id: z.string(),
  category: z.string(),
  subCategory: z.string(),
  purpose: selectedPurposeSchema,
  purposeLabels: parsedPurposeLabelsSchema,
  description: z.string(),
  rawAmount: moneyNumberSchema,
  allocatedAmount: moneyNumberSchema,
  itemCount: z.number().int(),
  itemIds: z.array(z.string()),
});

export const receiptV2OutputSchema = z.object({
  version: z.number().int().optional().describe("smartspend:webOnly"),
  receiptGroupId: z.string(),
  docType: z.string(),
  merchant: z.string().nullable(),
  description: z.string(),
  receiptDate: z.string().nullable(),
  dateSuggested: z.string().nullable(),
  dateOld: z.boolean(),
  currency: z.string().optional().describe("smartspend:webOnly"),
  currencyConfidence: z.string().optional().describe("smartspend:webOnly"),
  paymentMethod: z.string().nullable(),
  totals: receiptTotalsOutputSchema,
  mathStatus: z.string(),
  warnings: z.array(z.string()),
  recommendedMode: z.string(),
  availableModes: z.array(z.string()),
  items: z.array(receiptLineItemOutputSchema),
  categoryGroups: z.array(receiptCategoryGroupOutputSchema),
});

export const parseReceiptOutputSchema = z.object({
  amount: moneyNumberSchema,
  purpose: selectedPurposeSchema.nullable().optional(),
  purposeLabels: parsedPurposeLabelsSchema.nullable().optional(),
  description: z.string(),
  category: z.string(),
  subCategory: z.string().nullable(),
  type: z.string(),
  direction: z.string().nullable().optional(),
  ocrText: z.string().nullable(),
  confidence: z.number(),
  merchant: z.string().nullable(),
  tokensUsed: z.number().int().describe("smartspend:webOnly"),
  parsedBy: z.string().describe("smartspend:webOnly"),
  expenseId: z.number().int().nullable(),
  saved: z.boolean().describe("smartspend:webOnly"),
  receiptV2: receiptV2OutputSchema.nullable(),
});

export const monthTotalsOutputSchema = z.object({
  period: z.unknown().optional().describe("smartspend:webOnly"),
  totalExpense: moneyNumberSchema,
  totalIncome: moneyNumberSchema,
  totalTransfers: moneyNumberSchema.optional().describe("smartspend:webOnly"),
  totalInvestments: moneyNumberSchema.optional().describe("smartspend:webOnly"),
  netFlow: moneyNumberSchema,
  transactionCount: z.number().int(),
  expenseCount: z.number().int().optional().describe("smartspend:webOnly"),
  incomeCount: z.number().int().optional().describe("smartspend:webOnly"),
  dailyAverageExpense: moneyNumberSchema.optional().describe("smartspend:webOnly"),
});

export const compareMonthsDataOutputSchema = z.object({
  month1: monthTotalsOutputSchema,
  month2: monthTotalsOutputSchema,
  expenseDifference: moneyNumberSchema.describe("smartspend:webOnly"),
  expenseChangePercent: z.number().nullable().describe("smartspend:webOnly"),
  incomeDifference: moneyNumberSchema.describe("smartspend:webOnly"),
  netFlowDifference: moneyNumberSchema.describe("smartspend:webOnly"),
});

export const compareMonthsOutputSchema = z.object({
  comparison: z.string(),
  model: z.string().describe("smartspend:webOnly"),
  trace: z.unknown().describe("smartspend:webOnly"),
  data: compareMonthsDataOutputSchema,
});

export const monthlyInsightsOutputSchema = z.object({
  insights: z.string(),
  cached: z.boolean(),
  model: z.string().nullable(),
  persisted: z.boolean().optional(),
});

export const cachedMonthlyInsightsOutputSchema = z.object({
  exists: z.boolean(),
  insights: z.string().nullable(),
  model: z.string().nullable().optional(),
  createdAt: wireDateSchema.nullable().optional(),
  isPreCloseDraft: z.boolean(),
});

export const goalContributionOutputSchema = z.object({
  id: z.number().int(),
  amount: moneyDecimalSchema,
  createdAt: wireDateSchema.nullable(),
});

export const keptMoneyOutputSchema = z.object({
  value: moneyNumberSchema,
  currency: z.string(),
});

export const captureCounterpartyOutputSchema = z.object({
  type: z.string(),
  name: z.string().nullable(),
  merchantKey: z.string().nullable().optional(),
  phoneTail: z.string().nullable(),
  ipa: z.string().nullable().optional(),
  identityHmac: z.string().optional().describe("smartspend:webOnly"),
  identityKind: z.enum(["phone", "name"]).optional().describe("smartspend:webOnly"),
});

export const pendingCaptureReadingOutputSchema = z.object({
  readerVersion: z.string().describe("smartspend:webOnly"),
  kind: z.string(),
  direction: z.enum(["in", "out", "internal"]).nullable(),
  confidence: z.enum(["certain", "likely", "unsure"]),
  amount: keptMoneyOutputSchema.nullable(),
  currencyInferred: z.boolean().optional().describe("smartspend:webOnly"),
  amountEgp: keptMoneyOutputSchema.nullable().optional().describe("smartspend:webOnly"),
  fee: keptMoneyOutputSchema.nullable().optional().describe("smartspend:webOnly"),
  balanceAfter: keptMoneyOutputSchema.nullable().optional().describe("smartspend:webOnly"),
  cardSuffix: z.string().nullable(),
  accountSuffix: z.string().nullable(),
  counterparty: captureCounterpartyOutputSchema.nullable(),
  occurredAt: z.string().optional().describe("smartspend:webOnly"),
  timeFromMessage: z.boolean().optional().describe("smartspend:webOnly"),
  missing: z.array(z.string()).optional().describe("smartspend:webOnly"),
  sourceSlug: z.string().nullable(),
  sourceName: bilingualNameOutputSchema.nullable(),
  sender: z.string().nullable().optional().describe("smartspend:webOnly"),
  referenceHmac: z.string().nullable().optional().describe("smartspend:webOnly"),
  readBy: z.enum(["reader", "model"]).optional().describe("smartspend:webOnly"),
  imported: z.boolean().optional().describe("smartspend:webOnly"),
  readAgain: z.boolean().optional().describe("smartspend:webOnly"),
  walletPending: z.boolean().optional().describe("smartspend:webOnly"),
  markedWalletId: z.number().int().nullable().optional().describe("smartspend:webOnly"),
  statesTime: z.boolean().optional().describe("smartspend:webOnly"),
  cardKind: z.string().nullable().optional().describe("smartspend:webOnly"),
  modelRead: z.unknown().optional().describe("smartspend:webOnly"),
});

export const pendingCaptureSuggestionOutputSchema = z.object({
  type: z.enum(["expense", "income", "transfer"]),
  direction: z.enum(["incoming", "outgoing"]).nullable(),
  categoryId: z.string(),
  subCategoryId: z.string(),
  amountEgp: moneyNumberSchema.nullable(),
  from: z.enum(["memory", "catalog", "model", "default"]),
  category: z.string(),
  subCategory: z.string(),
});

export const pendingCaptureEventOutputSchema = z.object({
  eventId: z.number().int(),
  createdAt: wireDateSchema,
  reading: pendingCaptureReadingOutputSchema,
  possibleDuplicate: z.boolean(),
  suggestion: pendingCaptureSuggestionOutputSchema,
});

/**
 * Named DTO schemas emitted by `scripts/atlas/emit/dart.ts` into
 * `mobile/packages/smartspend_api/lib/src/generated/contracts.g.dart`.
 */
export const MOBILE_DTO_SCHEMAS = {
  SelectedPurposeDto: selectedPurposeSchema,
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
  SeasonCategorySpendingDto: seasonCategorySpendingOutputSchema,
  PreviousSeasonSpendingDto: previousSeasonSpendingOutputSchema,
  SeasonSpendingDto: seasonSpendingOutputSchema,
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
  NotMinePastDto: notMinePastOutputSchema,
  NotMinePreviewDto: notMinePreviewOutputSchema,
  SmartProfileLegacyDto: smartProfileLegacyOutputSchema,
  SmartProfileGamificationDto: smartProfileGamificationOutputSchema,
  SmartProfileDto: smartProfileOutputSchema,
  ParsedItemDto: parsedItemOutputSchema,
  ParseExpenseDto: parseExpenseOutputSchema,
  ReceiptTotalsDto: receiptTotalsOutputSchema,
  ReceiptLineItemDto: receiptLineItemOutputSchema,
  ReceiptCategoryGroupDto: receiptCategoryGroupOutputSchema,
  ReceiptV2Dto: receiptV2OutputSchema,
  ParseReceiptDto: parseReceiptOutputSchema,
  MonthTotalsDto: monthTotalsOutputSchema,
  CompareMonthsDataDto: compareMonthsDataOutputSchema,
  CompareMonthsDto: compareMonthsOutputSchema,
  MonthlyInsightsDto: monthlyInsightsOutputSchema,
  CachedMonthlyInsightsDto: cachedMonthlyInsightsOutputSchema,
  GoalContributionDto: goalContributionOutputSchema,
  KeptMoneyDto: keptMoneyOutputSchema,
  CaptureCounterpartyDto: captureCounterpartyOutputSchema,
  PendingCaptureReadingDto: pendingCaptureReadingOutputSchema,
  PendingCaptureSuggestionDto: pendingCaptureSuggestionOutputSchema,
  PendingCaptureEventDto: pendingCaptureEventOutputSchema,
} as const;

/** Procedure paths whose routers enforce these output schemas via `.output(...)` and have live DB contract fixtures. */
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
  "expense.getSeasonSpending": "SeasonSpendingDto",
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
  "goals.contributions": "List<GoalContributionDto>",
  "profile.listContacts": "ContactListDto",
  "profile.getSmartProfile": "SmartProfileDto",
  "capture.activity": "List<CaptureActivityItemDto>",
  "capture.pending": "List<PendingCaptureEventDto>",
  "capture.ignoreTarget": "NotMinePreviewDto",
  "ai.compareMonths": "CompareMonthsDto",
  "ai.getCachedMonthlyInsights": "CachedMonthlyInsightsDto",
} as const;

/** AI/media procedures that also enforce `.output(...)` schemas on the router (verified statically & in unit tests). */
export const MOBILE_AI_OUTPUT_PROCEDURES = {
  "ai.parseExpense": "ParseExpenseDto",
  "ai.parseVoiceExpense": "ParseExpenseDto",
  "ai.generateMonthlyInsights": "MonthlyInsightsDto",
  "image.parseReceipt": "ParseReceiptDto",
} as const;
