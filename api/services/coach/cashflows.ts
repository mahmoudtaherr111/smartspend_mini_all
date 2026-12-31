/**
 * Commitments and expected income (`scheduled_cashflows`) and what paid them (`cashflow_settlements`), for one user.
 * Every read and write is scoped to the user's id and type. A payment is linked to a due date only by the user
 * (a tap, or a confirmed draft in a call): a matching amount or word is offered as a suggestion, never linked on
 * its own, and the allocations of one expense never exceed it.
 */
import { TRPCError } from "@trpc/server";
import Decimal from "decimal.js";
import { and, desc, eq, gte, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { cashflowSettlements, commitmentOverrides, commitmentQuestions, commitmentScheduleItems, expenses, installmentPlans, scheduledCashflows, userContacts, userWallets } from "../../../db/schema";
import { businessDateKey, startOfBusinessDay } from "../../lib/app-time";
import { balanceGiven } from "../../lib/capture/wallet-links";
import { validateBusinessOwnership } from "../../lib/ownership-guard";
import { contactKey } from "../../lib/names/contact-name";
import { db } from "../../queries/connection";
import { getSystemSettings } from "../../lib/settings-cache";
import { walletBalancePolicies } from "../wallet-balance-policy";
import { walletBalancesNow } from "../wallet-balance-now";
import { financialMovement } from "../../../contracts/ledger-movement";
import { LOAN_CATEGORY, LOAN_SUBCATEGORY, getDebtAndGam3eyaStanding, isLoanRow, openingInLedger, plannedDebtTotal, repaymentsOf, type Repayment } from "../debt-ledger";
import { getProfileSnapshot } from "../finance-semantic-layer";
import { invalidateFinanceUserCache } from "../finance-semantic-layer/cache";
import { foldName } from "../../lib/names/name-key";
import { addDays, cashPosition, daysBetween, dueDays, isCalendarDay, nextDueAfter, occurrenceOn, occurrences, owedFromStart, passedWhileStopped, planRepriceOverrides, wholeSchedule, type CashPosition, type Occurrence, type ScheduleRow, type Shape, type SettlementRow } from "./schedule";

export type CashflowTx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type SettlementWriter = Pick<typeof db, "delete" | "select" | "update">;

export interface CoachUser {
  userId: number;
  userType: string;
}

export const CASHFLOW_KINDS = [
  "rent", "bill", "subscription", "school", "university", "lessons", "installment", "loan", "property", "card",
  "debt", "gam3eya", "salary", "freelance", "other",
] as const;
export type CashflowKind = (typeof CASHFLOW_KINDS)[number];

export interface CashflowInput {
  kind: CashflowKind;
  direction: "in" | "out";
  title: string;
  amount: number | null;
  recurrence: ScheduleRow["recurrence"];
  startDay: string | null;
  endDay?: string | null;
  certainty: "confirmed" | "estimated";
  installmentPlanId?: number | null;
  contactId?: number | null;
  businessId?: number | null;
  source: "user" | "voice" | "chat";
  /** The commitments ecosystem's fields (docs/decisions/0051-commitments-ecosystem.md); absent on older callers. */
  shape?: Shape | null;
  provider?: string | null;
  catalogSlug?: string | null;
  beneficiaryContactId?: number | null;
  intervalCount?: number | null;
  occurrenceCount?: number | null;
  paidBeforeCount?: number | null;
  totalAmount?: number | null;
  /** A debt: what was repaid of it before it was added; read only to find the loan entries it began with. */
  paidSoFar?: number | null;
  amountVaries?: boolean | null;
  paymentMethod?: string | null;
  gam3eyaTurn?: number | null;
  parentId?: number | null;
  category?: string | null;
  subCategory?: string | null;
  originExpenseId?: number | null;
  remindDaysBefore?: number | null;
  remindHour?: number | null;
  remindersEnabled?: boolean | null;
  /** The caller's key for this save, so a retry finds the row it made (`scheduled_cashflows_client_request_unique`). */
  clientRequestId?: string | null;
}

const scope = (user: CoachUser) => and(eq(scheduledCashflows.userId, user.userId), eq(scheduledCashflows.userType, user.userType));

/**
 * Written with every change to a commitment's dates, price or reminder settings: the reminder job works out again when
 * to look at it (`scheduled_cashflows.next_reminder_at`).
 */
export const REMIND_AGAIN = { nextReminderAt: null } as const;

export function toScheduleRow(row: typeof scheduledCashflows.$inferSelect, contactName: string | null = null): ScheduleRow {
  return {
    id: row.id,
    kind: row.kind,
    direction: row.direction === "in" ? "in" : "out",
    title: row.title,
    amount: row.amount,
    recurrence: row.recurrence as ScheduleRow["recurrence"],
    startDay: row.startDay,
    endDay: row.endDay,
    certainty: row.certainty === "estimated" ? "estimated" : "confirmed",
    status: row.status,
    stoppedOn: row.stoppedOn,
    trackedFrom: businessDateKey(row.createdAt),
    contactId: row.contactId,
    contactName,
    shape: (row.shape as Shape | null) ?? null,
    intervalCount: row.intervalCount,
    occurrenceCount: row.occurrenceCount,
    paidBeforeCount: row.paidBeforeCount,
    totalAmount: row.totalAmount,
    amountVaries: row.amountVaries,
    parentId: row.parentId,
  };
}

/** Attaches each row's dated items, its overrides and, for a varying amount, the average of its last three payments. */
export async function withScheduleDetails(
  user: CoachUser,
  rows: ScheduleRow[],
  reader: Pick<typeof db, "select"> = db,
  knownPaid?: Array<Pick<typeof cashflowSettlements.$inferSelect, "cashflowId" | "dueDay" | "amount">>,
): Promise<ScheduleRow[]> {
  if (!rows.length) return rows;
  const ids = rows.map((row) => row.id);
  const owner = (table: typeof commitmentScheduleItems | typeof commitmentOverrides | typeof cashflowSettlements) =>
    and(eq(table.userId, user.userId), eq(table.userType, user.userType), inArray(table.cashflowId, ids));
  const [items, overrides, paid] = await Promise.all([
    reader.select().from(commitmentScheduleItems).where(owner(commitmentScheduleItems)),
    reader.select().from(commitmentOverrides).where(owner(commitmentOverrides)),
    knownPaid !== undefined
      ? Promise.resolve([...knownPaid].sort((a, b) => b.dueDay.localeCompare(a.dueDay)))
      : rows.some((row) => row.amountVaries)
        ? reader.select({ cashflowId: cashflowSettlements.cashflowId, dueDay: cashflowSettlements.dueDay, amount: cashflowSettlements.amount })
          .from(cashflowSettlements).where(owner(cashflowSettlements)).orderBy(desc(cashflowSettlements.dueDay)).limit(500)
        : Promise.resolve([]),
  ]);
  return attachScheduleDetails(rows, { items, overrides, paid });
}

type DetailRows = {
  items: Array<Pick<typeof commitmentScheduleItems.$inferSelect, "cashflowId" | "dueDay" | "amount" | "label">>;
  overrides: Array<Pick<typeof commitmentOverrides.$inferSelect, "cashflowId" | "dueDay" | "action" | "newDay" | "amount">>;
  /** Latest due day first. */
  paid: Array<Pick<typeof cashflowSettlements.$inferSelect, "cashflowId" | "dueDay" | "amount">>;
};

/** The same from rows already read: the reminder job reads those of many people at once. */
export function attachScheduleDetails(rows: ScheduleRow[], { items, overrides, paid }: DetailRows): ScheduleRow[] {
  return rows.map((row) => {
    const own = paid.filter((settlement) => settlement.cashflowId === row.id);
    const byDay = new Map<string, Decimal>();
    for (const settlement of own) byDay.set(settlement.dueDay, (byDay.get(settlement.dueDay) ?? new Decimal(0)).plus(settlement.amount));
    const recent = [...byDay.values()].slice(0, 3);
    return {
      ...row,
      items: items.filter((item) => item.cashflowId === row.id).map((item) => ({ dueDay: item.dueDay, amount: item.amount, label: item.label })),
      overrides: overrides.filter((item) => item.cashflowId === row.id).map((item) => ({
        dueDay: item.dueDay, action: item.action as "skip" | "move" | "amount", newDay: item.newDay, amount: item.amount,
      })),
      estimatedAmount: row.amountVaries && recent.length
        ? recent.reduce((sum, value) => sum.plus(value), new Decimal(0)).div(recent.length).toDecimalPlaces(2).toNumber()
        : null,
    };
  });
}

export async function listCashflows(
  user: CoachUser,
  options?: { settlements?: Array<Pick<typeof cashflowSettlements.$inferSelect, "cashflowId" | "dueDay" | "amount">> },
): Promise<ScheduleRow[]> {
  const rows = await db.select({ schedule: scheduledCashflows, contactName: userContacts.name }).from(scheduledCashflows)
    .leftJoin(userContacts, and(eq(userContacts.id, scheduledCashflows.contactId), eq(userContacts.userId, user.userId), eq(userContacts.userType, user.userType)))
    .where(and(scope(user), inArray(scheduledCashflows.status, ["active", "paused"])))
    .orderBy(desc(scheduledCashflows.createdAt)).limit(200);
  return withScheduleDetails(user, rows.map((row) => toScheduleRow(row.schedule, row.contactName)), db, options?.settlements);
}

/**
 * Reads active/paused schedules and settlements from `fromDay` once each, including pre-`startDay` settlements of
 * counted repeating rows and reusing those settlements for varying-bill averages so opening the calendar never queries
 * `scheduled_cashflows` or `cashflow_settlements` more than once.
 */
export async function loadCashflowsAndSettlements(user: CoachUser, fromDay: string) {
  const rawRows = await db.select({ schedule: scheduledCashflows, contactName: userContacts.name }).from(scheduledCashflows)
    .leftJoin(userContacts, and(eq(userContacts.id, scheduledCashflows.contactId), eq(userContacts.userId, user.userId), eq(userContacts.userType, user.userType)))
    .where(and(scope(user), inArray(scheduledCashflows.status, ["active", "paused"])))
    .orderBy(desc(scheduledCashflows.createdAt)).limit(200);
  const baseRows = rawRows.map((row) => toScheduleRow(row.schedule, row.contactName));
  const settlements = await listSettlementsForSchedules(user, baseRows, fromDay);
  const schedules = await withScheduleDetails(user, baseRows, db, settlements);
  return { schedules, settlements };
}

/** Exact normalized names only: overlapping or duplicate names need the user's choice, never a fuzzy guess. */
export async function resolveCashflowContact(user: CoachUser, input: { id?: number; name?: string }) {
  const rows = await db.select({ id: userContacts.id, name: userContacts.name, relation: userContacts.relation }).from(userContacts).where(and(
    eq(userContacts.userId, user.userId), eq(userContacts.userType, user.userType), isNull(userContacts.archivedAt),
    ...(input.id !== undefined ? [eq(userContacts.id, input.id)] : []),
  ));
  const matches = input.name ? rows.filter((row) => contactKey(row.name) === contactKey(input.name!)) : rows;
  if (matches.length > 1) return { error: "الاسم ده متسجل أكتر من مرة. اسأل مين المقصود من الاختيارات، من غير تخمين ولا قراءة أرقام الأشخاص.", choices: matches.slice(0, 10).map((row) => ({ contact_id: row.id, name: row.name, relation: row.relation })) };
  if (!matches.length) return input.id !== undefined
    ? { error: "الشخص ده مش موجود بالاسم والرقم دول في جهات اتصالك. راجع الشخص قبل المسودة." }
    : { contact: null };
  return { contact: matches[0] };
}

type Payment = Pick<typeof expenses.$inferSelect, "amount" | "type" | "category" | "subCategory" | "contactId" | "businessId" | "status" | "movementKind" | "movement">;
type Payable = Pick<ScheduleRow, "kind" | "direction" | "contactId">;

/**
 * Used by suggestions, confirmation and edits: a transfer's direction is never inferred from its positive size.
 * `byHand`: the person chose this payment for this commitment. An entry of the person's business pays a commitment like
 * any other (the shop's rent); a debt is kept with people's balances, which hold personal entries only.
 */
export function canPayCashflow(schedule: Payable, payment: Payment, byHand = false): boolean {
  if (payment.status !== "confirmed" || new Decimal(payment.amount).lte(0)) return false;
  const rightWay = payment.type === "transfer"
    ? payment.movement === (schedule.direction === "in" ? "in" : "out")
    : payment.type === (schedule.direction === "in" ? "income" : "expense");
  // The commitment's person is evidence, not a requirement: a bank transfer rarely carries the landlord's contact. A
  // payment that names someone else is never taken as theirs, but the person may say it is («عم حسن» is «الحاج حسن»
  // who owns the flat). A debt is with its very person.
  const someoneElse = schedule.contactId != null && payment.contactId != null && payment.contactId !== schedule.contactId;
  if (!rightWay || (someoneElse && (!byHand || schedule.kind === "debt"))) return false;
  const financial = financialMovement(payment);
  // Paying a credit card moves the user's own money: it is a card payment, never new spending.
  if (schedule.kind === "card" || financial?.kind === "card_payment") {
    return schedule.kind === "card" && financial?.kind === "card_payment";
  }
  if (financial?.excluded) return false;
  return schedule.kind !== "debt" || (payment.businessId === null && (financial ? financial.kind === "loan" : payment.category === LOAN_CATEGORY && payment.subCategory === LOAN_SUBCATEGORY));
}

/** Every id a commitment keeps is the person's own: their installment plan, people, business and entry. */
async function assertOwned(
  user: CoachUser,
  input: Pick<CashflowInput, "installmentPlanId" | "contactId" | "beneficiaryContactId" | "businessId" | "originExpenseId">,
): Promise<void> {
  if (input.installmentPlanId) {
    const [plan] = await db.select({ id: installmentPlans.id }).from(installmentPlans).where(and(
      eq(installmentPlans.id, input.installmentPlanId), eq(installmentPlans.userId, user.userId), eq(installmentPlans.userType, user.userType),
    )).limit(1);
    if (!plan) throw new TRPCError({ code: "NOT_FOUND", message: "خطة القسط دي مش موجودة." });
  }
  const people = [...new Set([input.contactId, input.beneficiaryContactId].filter((id): id is number => id != null))];
  if (people.length) {
    const own = await db.select({ id: userContacts.id }).from(userContacts).where(and(
      inArray(userContacts.id, people), eq(userContacts.userId, user.userId), eq(userContacts.userType, user.userType),
    ));
    if (own.length < people.length) throw new TRPCError({ code: "NOT_FOUND", message: "الشخص ده مش في جهات اتصالك." });
  }
  if (input.businessId && !(await validateBusinessOwnership(user.userId, input.businessId, user.userType))) {
    throw new TRPCError({ code: "NOT_FOUND", message: "المشروع ده مش موجود عندك." });
  }
  if (input.originExpenseId) {
    const [entry] = await db.select({ id: expenses.id }).from(expenses).where(and(
      eq(expenses.userId, user.userId), eq(expenses.userType, user.userType), eq(expenses.id, input.originExpenseId),
    )).limit(1);
    if (!entry) throw new TRPCError({ code: "NOT_FOUND", message: "العملية دي مش موجودة." });
  }
}

/** The commitment a caller already made under this key, if any: what a retry of a lost answer gets back. */
export async function cashflowByRequest(user: CoachUser, clientRequestId: string, reader: Pick<typeof db, "select"> = db): Promise<{ id: number } | null> {
  const [row] = await reader.select({ id: scheduledCashflows.id }).from(scheduledCashflows).where(and(
    scope(user), eq(scheduledCashflows.clientRequestId, clientRequestId),
  )).limit(1);
  return row ?? null;
}

/**
 * Inserts one commitment row, inside the caller's transaction when it passes one. A row with a `clientRequestId`
 * that already exists is found, not inserted again, so a retried save returns the first row's id.
 */
export async function createCashflow(user: CoachUser, input: CashflowInput, executor?: CashflowTx): Promise<{ id: number }> {
  if (executor) return insertCashflow(user, input, executor);
  const made = await db.transaction((tx) => insertCashflow(user, input, tx));
  await invalidateFinanceUserCache(user.userId, user.userType).catch(() => undefined);
  return made;
}

async function insertCashflow(user: CoachUser, input: CashflowInput, executor: CashflowTx): Promise<{ id: number }> {
  assertDates(input);
  await assertOwned(user, input);
  if (input.clientRequestId) {
    const made = await cashflowByRequest(user, input.clientRequestId, executor);
    if (made) return made;
  }
  if (input.installmentPlanId) {
    // An installment plan has one schedule: a second one would count the same installment twice.
    const [existing] = await executor.select({ id: scheduledCashflows.id }).from(scheduledCashflows).where(and(
      scope(user), eq(scheduledCashflows.installmentPlanId, input.installmentPlanId),
    )).limit(1);
    if (existing) throw new TRPCError({ code: "CONFLICT", message: "القسط ده ليه موعد متسجل بالفعل؛ عدّله بدل ما تضيفه تاني." });
  }
  // A debt with a person: which of the loans already in the ledger it is, so their balance counts it once, and which
  // of the repayments there are its own.
  const opening = input.kind === "debt" && input.contactId && !input.businessId
    ? await openingInLedger(executor, user, {
      contactId: input.contactId, direction: input.direction, total: plannedDebtTotal(input), paidSoFar: input.paidSoFar ?? 0,
      originExpenseId: input.originExpenseId ?? null,
    })
    : { recorded: new Decimal(0), originExpenseId: input.originExpenseId ?? null, repayments: [] };
  const [inserted] = await executor.insert(scheduledCashflows).values({
    userId: user.userId,
    userType: user.userType,
    kind: input.kind,
    direction: input.direction,
    title: input.title,
    amount: input.amount === null ? null : new Decimal(input.amount).toFixed(2),
    recurrence: input.recurrence,
    startDay: input.startDay,
    endDay: input.endDay ?? null,
    certainty: input.certainty,
    source: input.source,
    installmentPlanId: input.installmentPlanId ?? null,
    contactId: input.contactId ?? null,
    businessId: input.businessId ?? null,
    shape: input.shape ?? null,
    provider: input.provider ?? null,
    catalogSlug: input.catalogSlug ?? null,
    beneficiaryContactId: input.beneficiaryContactId ?? null,
    intervalCount: Math.max(1, Math.floor(input.intervalCount ?? 1)),
    occurrenceCount: input.occurrenceCount ?? null,
    paidBeforeCount: Math.max(0, Math.floor(input.paidBeforeCount ?? 0)),
    totalAmount: input.totalAmount == null ? null : new Decimal(input.totalAmount).toFixed(2),
    amountVaries: input.amountVaries ?? false,
    paymentMethod: input.paymentMethod ?? null,
    gam3eyaTurn: input.gam3eyaTurn ?? null,
    parentId: input.parentId ?? null,
    category: input.category ?? null,
    subCategory: input.subCategory ?? null,
    originExpenseId: opening.originExpenseId,
    openingRecorded: opening.recorded.toFixed(2),
    remindDaysBefore: input.remindDaysBefore ?? null,
    remindHour: input.remindHour ?? null,
    remindersEnabled: input.remindersEnabled ?? true,
    clientRequestId: input.clientRequestId ?? null,
  });
  const id = Number(inserted.insertId);
  if (opening.repayments.length) await linkRepayments(executor, user, id, opening.repayments);
  return { id };
}

/** Links repayments already in the ledger to the open dates of their debt, oldest first, up to what is left of it. */
async function linkRepayments(tx: CashflowTx, user: CoachUser, cashflowId: number, repayments: Repayment[]): Promise<void> {
  const [row] = await tx.select().from(scheduledCashflows).where(and(scope(user), eq(scheduledCashflows.id, cashflowId))).limit(1);
  if (!row) return;
  const [schedule] = await withScheduleDetails(user, [toScheduleRow(row)], tx);
  const settled = await tx.select().from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.cashflowId, cashflowId),
  ));
  const open = wholeSchedule(schedule, settled, businessDateKey()).map((item) => ({ dueDay: item.dueDay, left: new Decimal(item.remaining ?? 0) }));
  for (const repayment of repayments) {
    let free = repayment.amount;
    for (const date of open) {
      const part = Decimal.min(free, date.left);
      if (part.lte(0)) continue;
      await settleInTx(tx, user, { cashflowId, dueDay: date.dueDay, expenseId: repayment.id, amount: part.toNumber(), matchedBy: "auto" }, false, true);
      date.left = date.left.minus(part);
      free = free.minus(part);
    }
  }
}

/**
 * A debt being stopped is over: a repayment typed to its person since it was added, and linked to nothing, was of this
 * debt when leaving it out would turn the lender into the borrower. One the person said is of no commitment stays apart.
 */
async function claimRepayments(tx: CashflowTx, user: CoachUser, debt: typeof scheduledCashflows.$inferSelect): Promise<void> {
  if (debt.kind !== "debt" || !debt.contactId || debt.businessId !== null || !plannedDebtTotal(debt)) return;
  const { balances } = await getDebtAndGam3eyaStanding(user.userId, user.userType, tx);
  const balance = new Decimal(balances.find((item) => item.contactId === debt.contactId)?.balance ?? 0);
  let turned = debt.direction === "in" ? balance.negated() : balance;
  if (turned.lte(0)) return;
  // What was repaid of the part the ledger holds is this debt's too.
  turned = turned.plus(debt.openingRecorded);
  const typed = await repaymentsOf(tx, user, { contactId: debt.contactId, direction: debt.direction === "in" ? "in" : "out" }, businessDateKey(debt.createdAt));
  const refused = typed.length ? await tx.select({ expenseId: commitmentQuestions.expenseId }).from(commitmentQuestions).where(and(
    eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType), eq(commitmentQuestions.answer, "none"),
    inArray(commitmentQuestions.expenseId, typed.map((item) => item.id)),
  )) : [];
  const claimed: Repayment[] = [];
  for (const item of typed) {
    if (turned.lte(0)) break;
    if (refused.some((question) => question.expenseId === item.id)) continue;
    const amount = Decimal.min(turned, item.amount);
    claimed.push({ id: item.id, amount });
    turned = turned.minus(amount);
  }
  if (claimed.length) await linkRepayments(tx, user, debt.id, claimed);
}

/**
 * After the person said which past dates of a debt they had paid: the loan already in the ledger may be exactly what is
 * left of it, as when they give what was repaid while adding it, and then the balance counts it once.
 */
export async function recognizeOpening(tx: CashflowTx, user: CoachUser, id: number): Promise<void> {
  const [debt] = await tx.select().from(scheduledCashflows).where(and(scope(user), eq(scheduledCashflows.id, id))).limit(1);
  if (!debt || debt.kind !== "debt" || !debt.contactId || debt.businessId !== null || debt.originExpenseId || Number(debt.openingRecorded)) return;
  const paid = await tx.select({ amount: cashflowSettlements.amount }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.cashflowId, id), isNull(cashflowSettlements.expenseId),
  ));
  const paidSoFar = paid.reduce((sum, item) => sum.plus(item.amount), new Decimal(0)).toNumber();
  if (!paidSoFar) return;
  const { recorded, originExpenseId } = await openingInLedger(tx, user, {
    contactId: debt.contactId, direction: debt.direction === "in" ? "in" : "out", total: plannedDebtTotal(debt), paidSoFar, originExpenseId: null,
  }, id);
  if (recorded.gt(0)) await tx.update(scheduledCashflows).set({ openingRecorded: recorded.toFixed(2), originExpenseId }).where(and(scope(user), eq(scheduledCashflows.id, id)));
}

function assertDates(input: { startDay?: string | null; endDay?: string | null }) {
  if ((input.startDay != null && !isCalendarDay(input.startDay)) || (input.endDay != null && !isCalendarDay(input.endDay)) ||
      (input.startDay && input.endDay && input.endDay < input.startDay)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "ميعاد الالتزام مش صحيح. اختار يوم موجود، والنهاية بعد البداية." });
  }
}

export async function updateCashflow(
  user: CoachUser,
  id: number,
  patch: Partial<Omit<CashflowInput, "source" | "installmentPlanId" | "parentId" | "originExpenseId" | "shape" | "paidSoFar">> & { status?: "active" | "paused" | "ended" },
): Promise<void> {
  await assertOwned(user, { contactId: patch.contactId, beneficiaryContactId: patch.beneficiaryContactId, businessId: patch.businessId });
  const set: Partial<typeof scheduledCashflows.$inferInsert> = {};
  if (patch.provider !== undefined) set.provider = patch.provider;
  if (patch.beneficiaryContactId !== undefined) set.beneficiaryContactId = patch.beneficiaryContactId;
  if (patch.intervalCount != null) set.intervalCount = Math.max(1, Math.floor(patch.intervalCount));
  if (patch.occurrenceCount !== undefined) set.occurrenceCount = patch.occurrenceCount;
  if (patch.paidBeforeCount != null) set.paidBeforeCount = Math.max(0, Math.floor(patch.paidBeforeCount));
  if (patch.totalAmount !== undefined) set.totalAmount = patch.totalAmount === null ? null : new Decimal(patch.totalAmount).toFixed(2);
  if (patch.amountVaries != null) set.amountVaries = patch.amountVaries;
  if (patch.paymentMethod !== undefined) set.paymentMethod = patch.paymentMethod;
  if (patch.gam3eyaTurn !== undefined) set.gam3eyaTurn = patch.gam3eyaTurn;
  if (patch.category !== undefined) set.category = patch.category;
  if (patch.subCategory !== undefined) set.subCategory = patch.subCategory;
  if (patch.remindDaysBefore !== undefined) set.remindDaysBefore = patch.remindDaysBefore;
  if (patch.remindHour !== undefined) set.remindHour = patch.remindHour;
  if (patch.remindersEnabled != null) set.remindersEnabled = patch.remindersEnabled;
  if (patch.kind) set.kind = patch.kind;
  if (patch.direction) set.direction = patch.direction;
  if (patch.title) set.title = patch.title;
  if (patch.amount !== undefined) set.amount = patch.amount === null ? null : new Decimal(patch.amount).toFixed(2);
  if (patch.recurrence) set.recurrence = patch.recurrence;
  if (patch.startDay !== undefined) set.startDay = patch.startDay;
  if (patch.endDay !== undefined) set.endDay = patch.endDay;
  if (patch.certainty) set.certainty = patch.certainty;
  if (patch.contactId !== undefined) set.contactId = patch.contactId;
  if (patch.businessId !== undefined) set.businessId = patch.businessId;
  if (patch.status) set.status = patch.status;
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(scheduledCashflows).where(and(scope(user), eq(scheduledCashflows.id, id))).limit(1).for("update");
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الالتزام ده مش موجود." });
    if (!Object.keys(set).length) return;
    // An ended commitment was stopped the day it was paused, if it was.
    if (set.status === "active") set.stoppedOn = null;
    else if (set.status && row.status === "active") set.stoppedOn = businessDateKey();
    const [changed] = await withScheduleDetails(user, [toScheduleRow({ ...row, ...set } as typeof row)], tx);
    assertDates(changed);
    assertDebtInstallments(changed);
    const allocations = await tx.select().from(cashflowSettlements).where(and(
      eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.cashflowId, id),
    ));
    const scheduleChanged = (set.startDay !== undefined && set.startDay !== row.startDay)
      || (set.recurrence !== undefined && set.recurrence !== row.recurrence)
      || (set.intervalCount !== undefined && set.intervalCount !== row.intervalCount)
      || (set.endDay !== undefined && set.endDay !== row.endDay)
      || (set.occurrenceCount !== undefined && set.occurrenceCount !== row.occurrenceCount);
    const paidByDay = new Map<string, Decimal>();
    let hasOffRuleSettlement = false;
    for (const allocation of allocations) {
      paidByDay.set(allocation.dueDay, (paidByDay.get(allocation.dueDay) ?? new Decimal(0)).plus(allocation.amount));
      if (scheduleChanged) {
        const wasHistorical = Boolean(row.startDay && allocation.dueDay < row.startDay);
        const staysHistorical = Boolean(wasHistorical && changed.startDay && allocation.dueDay < changed.startDay);
        if (!staysHistorical && !dueDays(changed, allocation.dueDay, allocation.dueDay).length) {
          hasOffRuleSettlement = true;
        }
      }
      if (allocation.expenseId !== null) {
        const [payment] = await tx.select().from(expenses).where(and(eq(expenses.id, allocation.expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType))).limit(1);
        if (!payment || !canPayCashflow(changed, payment, allocation.matchedBy !== "auto")) throw new TRPCError({ code: "CONFLICT", message: "التعديل ده مش متوافق مع السداد المربوط. فكّ ربط السداد الأول." });
      }
    }
    if (hasOffRuleSettlement) {
      // One-off commitments and fixed-date schedules have no repeating rule to move forward; moving a paid date there
      // still requires unlinking first. Repeating commitments keep their paid historical dates and apply the new due
      // day from the next unpaid date onward.
      if (changed.recurrence === "once" || changed.shape === "schedule" || !changed.startDay) {
        throw new TRPCError({ code: "CONFLICT", message: "فيه سداد مربوط بالميعاد القديم. فكّ ربطه قبل تغيير الميعاد." });
      }
      const lastPaidDay = [...paidByDay.keys()].sort().at(-1)!;
      const samePaidMonth = changed.recurrence === "monthly" && changed.startDay.slice(0, 7) === lastPaidDay.slice(0, 7);
      if (changed.startDay <= lastPaidDay || samePaidMonth) {
        let nextStart = nextDueAfter(changed, changed.startDay <= lastPaidDay ? lastPaidDay : changed.startDay);
        if (nextStart && changed.recurrence === "monthly" && nextStart.slice(0, 7) === lastPaidDay.slice(0, 7)) {
          nextStart = nextDueAfter(changed, nextStart);
        }
        if (!nextStart) throw new TRPCError({ code: "CONFLICT", message: "فيه سداد مربوط بالميعاد القديم. فكّ ربطه قبل تغيير الميعاد." });
        set.startDay = nextStart;
        changed.startDay = nextStart;
      }
      assertDates(changed);
    }
    if ((scheduleChanged || set.paidBeforeCount !== undefined) && changed.occurrenceCount != null) {
      const allowed = changed.shape === "gam3eya"
        ? changed.occurrenceCount
        : changed.occurrenceCount - Math.max(0, changed.paidBeforeCount ?? 0);
      if (paidByDay.size > allowed) {
        throw new TRPCError({ code: "CONFLICT", message: "عدد الأقساط الجديد أقل من اللي اتدفع بالفعل." });
      }
    }
    if (changed.shape === "balance" && changed.totalAmount != null && [...paidByDay.values()].reduce((sum, paid) => sum.plus(paid), new Decimal(0)).gt(changed.totalAmount)) {
      throw new TRPCError({ code: "CONFLICT", message: "المبلغ الجديد أقل من السداد المربوط. راجع السداد الأول." });
    }
    // A repeating commitment's new price applies to every unpaid date (past, today and future). Only dates that
    // already have a settlement keep the price they were billed at (an `amount` override), so a raise never reopens
    // paid months and a lower price never conflicts with them. A one-off amount or a debt is one amount: lowering it
    // below what was paid is still refused.
    const today = businessDateKey();
    const settledDays = new Set(paidByDay.keys());
    const repeatingPrice = set.amount !== undefined && set.amount !== null
      && row.recurrence !== "once" && row.kind !== "debt"
      && (row.shape === null || row.shape === "recurring" || row.shape === "fixed" || row.shape === "gam3eya");
    if (repeatingPrice) {
      const existingOverrides = await tx.select({ id: commitmentOverrides.id, dueDay: commitmentOverrides.dueDay, action: commitmentOverrides.action })
        .from(commitmentOverrides).where(and(
          eq(commitmentOverrides.userId, user.userId), eq(commitmentOverrides.userType, user.userType),
          eq(commitmentOverrides.cashflowId, id),
        ));
      const plan = planRepriceOverrides({
        oldAmount: row.amount,
        newAmount: set.amount!,
        today,
        settledDays,
        existingOverrides,
      });
      // The paid dates of an amount that varies came to what was paid: they need no price of their own.
      for (const dueDay of row.amountVaries ? [] : plan.pinDays) {
        await tx.insert(commitmentOverrides).values({
          userId: user.userId, userType: user.userType, cashflowId: id, dueDay,
          action: "amount", newDay: null, amount: new Decimal(row.amount!).toFixed(2),
        }).onDuplicateKeyUpdate({ set: { action: "amount" } });
      }
      if (plan.clearOverrideIds.length) {
        await tx.delete(commitmentOverrides).where(and(
          eq(commitmentOverrides.userId, user.userId), eq(commitmentOverrides.userType, user.userType),
          eq(commitmentOverrides.cashflowId, id), inArray(commitmentOverrides.id, plan.clearOverrideIds),
        ));
      }
    }
    // The amount stops varying: the months already paid came to what was paid.
    if (row.amountVaries && !changed.amountVaries && settledDays.size) {
      await tx.update(cashflowSettlements).set({ closesDue: true }).where(and(
        eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.cashflowId, id),
      ));
    }
    const lowered = set.amount != null && (row.amount === null || new Decimal(set.amount).lt(row.amount));
    // A debt's installments share its total: a repayment above one of them belongs to the next ones.
    if (lowered && !repeatingPrice && changed.shape !== "balance" && [...paidByDay.values()].some((paid) => paid.gt(changed.amount!))) throw new TRPCError({ code: "CONFLICT", message: "المبلغ الجديد أقل من السداد المربوط. راجع السداد الأول." });
    await tx.update(scheduledCashflows).set({ ...set, ...REMIND_AGAIN }).where(and(scope(user), eq(scheduledCashflows.id, id)));
    if (row.shape === "gam3eya") await alignPayouts(tx, user, toScheduleRow(row), changed, settledDays);
    if (set.status === "active" && row.stoppedOn) await skipStoppedDates(tx, user, row, allocations);
    if (set.status === "ended" && row.status !== "ended") await claimRepayments(tx, user, { ...row, ...set } as typeof row);
    // A gam3eya's payouts stop, pause and come back with it.
    if (set.status) await tx.update(scheduledCashflows).set({ status: set.status, ...REMIND_AGAIN, ...(set.stoppedOn !== undefined ? { stoppedOn: set.stoppedOn } : {}) }).where(and(scope(user), eq(scheduledCashflows.parentId, id)));
  });
  await invalidateFinanceUserCache(user.userId, user.userType).catch(() => undefined);
}

/**
 * A rent or a bill coming back is not owed for the time it was stopped: its dates since then that nobody paid are
 * skipped. A plan, a debt or a gam3eya owes its dates all the same, and the app asks which of them were paid
 * (`setCommitmentStatus` in ./commitments.ts).
 */
async function skipStoppedDates(tx: CashflowTx, user: CoachUser, row: typeof scheduledCashflows.$inferSelect, settled: Array<typeof cashflowSettlements.$inferSelect>): Promise<void> {
  const [before] = await withScheduleDetails(user, [toScheduleRow(row)], tx);
  if (owedFromStart(before)) return;
  const today = businessDateKey();
  const passed = passedWhileStopped(before, wholeSchedule({ ...before, status: "active" }, settled, today), today);
  if (!passed.length) return;
  const skip = { action: "skip", newDay: null, amount: null };
  await tx.insert(commitmentOverrides).values(passed.map((item) => ({ userId: user.userId, userType: user.userType, cashflowId: row.id, dueDay: item.dueDay, ...skip })))
    .onDuplicateKeyUpdate({ set: skip });
}

/** The installments of a debt must reach its total and not run past it: the last one is what is left. */
export function assertDebtInstallments(row: Partial<Pick<ScheduleRow, "shape" | "amount" | "totalAmount" | "occurrenceCount">>) {
  if (row.shape !== "balance" || row.amount == null || row.totalAmount == null || row.occurrenceCount == null) return;
  if (new Decimal(row.amount).times(row.occurrenceCount - 1).gte(row.totalAmount)) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "القسط في عدد المرات أكبر من المبلغ كله. قلّل القسط أو عدد المرات." });
  }
}

/**
 * After a gam3eya's amount, months or first day change: each payout not yet received is again one share for every month,
 * on its turn's new day. Refused when the months no longer reach a turn still to come.
 */
async function alignPayouts(tx: CashflowTx, user: CoachUser, before: ScheduleRow, after: ScheduleRow, settledDays: ReadonlySet<string> = new Set()): Promise<void> {
  if (after.amount === before.amount && after.occurrenceCount === before.occurrenceCount && after.startDay === before.startDay) return;
  const payouts = await tx.select().from(scheduledCashflows).where(and(scope(user), eq(scheduledCashflows.parentId, before.id), eq(scheduledCashflows.direction, "in")));
  if (!payouts.length || after.amount === null || !after.occurrenceCount) return;
  const received = await tx.select({ cashflowId: cashflowSettlements.cashflowId }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), inArray(cashflowSettlements.cashflowId, payouts.map((payout) => payout.id)),
  ));
  const closed = new Set(received.map((item) => item.cashflowId));
  const share = new Decimal(after.amount).div(payouts.length);
  const oldHist = before.startDay ? [...settledDays].filter((d) => d < before.startDay!).sort() : [];
  const nextHist = after.startDay ? [...settledDays].filter((d) => d < after.startDay!).sort() : [];
  const old = [...oldHist, ...dueDays(before, "1900-01-01", "2999-12-31")].slice(0, before.occurrenceCount ?? undefined);
  const next = [...nextHist, ...dueDays(after, "1900-01-01", "2999-12-31")].slice(0, after.occurrenceCount);
  for (const payout of payouts) {
    if (closed.has(payout.id)) continue;
    const turn = payout.startDay ? old.indexOf(payout.startDay) : -1;
    if (turn >= 0 && !next[turn]) throw new TRPCError({ code: "BAD_REQUEST", message: `دورك في القبض رقم ${turn + 1}. عدد الشهور لازم يوصله.` });
    await tx.update(scheduledCashflows).set({
      amount: share.times(after.occurrenceCount).toFixed(2), ...(turn >= 0 ? { startDay: next[turn] } : {}), ...REMIND_AGAIN,
    }).where(and(scope(user), eq(scheduledCashflows.id, payout.id)));
  }
}

/**
 * Records that a payment settles (part of) a due date. With `expenseId` it is that ledger row, which must be the
 * user's, money going out (or in, for income), and not already allocated beyond its amount; without, the user says
 * it was paid off the records, once per due date. The due date must be one of the schedule's own.
 */
type SettlementInput = {
  cashflowId: number;
  dueDay: string;
  expenseId?: number | null;
  amount?: number | null;
  matchedBy?: "user" | "auto" | "question" | "voice" | "chat";
  /** All the date comes to this time: a price that moved (`decideMatch`). */
  pinAmount?: number | null;
  /** The person confirmed that this date came to more than its amount (a late fee): it takes what was paid. */
  acceptMore?: boolean;
  /** The app's key for one payment off the records, the same on every retry; what lets a date take several of them. */
  clientRequestId?: string | null;
};

/** Kinds whose amount moves from time to time without being another commitment. */
const REPRICEABLE = new Set(["subscription", "bill"]);

/** How far a payment the person linked by hand may be from a date's amount and still be the whole of it. */
const LINK_DRIFT = new Decimal("0.15");

export async function settle(user: CoachUser, input: SettlementInput): Promise<{ id: number; amount: number }> {
  return db.transaction(tx => settleInTx(tx, user, input));
}

/** One automatic allocation set. No dates remain linked if a later allocation fails. */
export async function settleMatchedPayment(user: CoachUser, cashflowId: number, expenseId: number, allocations: Array<{ dueDay: string; amount: number }>,
  pin?: { dueDay: string; amount: number }) {
  return db.transaction(async tx => {
    const ids: number[] = [];
    for (const allocation of allocations) {
      const pinAmount = pin && pin.dueDay === allocation.dueDay ? pin.amount : null;
      const result = await settleInTx(tx, user, { ...allocation, cashflowId, expenseId, matchedBy: "auto", pinAmount }, ids.length === 0);
      ids.push(result.id);
    }
    return ids;
  });
}

/**
 * `settle` inside a transaction the caller holds, so a commitment and its earlier payments are saved together.
 *
 * What a date takes: an exact amount takes up to what is left of it, and more only when the person said so
 * (`acceptMore`); an estimate, or an amount nobody knows, takes whatever was paid, because a guess is never a limit. A payment the person links by hand is the whole of a subscription's or a bill's date whatever its size,
 * and of any other date when it is close to its amount; a debt never is, since its repayments come in parts.
 */
export async function settleInTx(tx: CashflowTx, user: CoachUser, input: SettlementInput, requireUnallocated = false, allowEnded = false) {
  const [row] = await tx.select().from(scheduledCashflows).where(and(scope(user), eq(scheduledCashflows.id, input.cashflowId))).limit(1).for("update");
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الالتزام ده مش موجود." });
  if (row.status === "ended" && !allowEnded) {
    throw new TRPCError({ code: "CONFLICT", message: "الالتزام ده منتهي. رجّعه شغّال الأول عشان تسجّل عليه سداد." });
  }
  const [schedule] = await withScheduleDetails(user, [toScheduleRow(row)], tx);
  const allPaidRows = await tx.select().from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
    eq(cashflowSettlements.cashflowId, input.cashflowId),
  ));
  const paidRows = allPaidRows.filter((item) => item.dueDay === input.dueDay);
  const occurrence = isCalendarDay(input.dueDay) ? occurrenceOn(schedule, allPaidRows, input.dueDay, businessDateKey()) : null;
  if (!occurrence) throw new TRPCError({ code: "BAD_REQUEST", message: "اليوم ده مش من مواعيد الالتزام ده." });
  if (paidRows.length > 0 && (occurrence.remaining === null || occurrence.remaining === 0)) {
    throw new TRPCError({ code: "CONFLICT", message: "الموعد ده متسدد بالفعل." });
  }
  const paid = new Decimal(occurrence.paid);
  const byHand = (input.matchedBy ?? "user") !== "auto";
  /** What the date still owes; null when any amount pays it. */
  let owed = occurrence.remaining === null || occurrence.estimated ? null : new Decimal(occurrence.remaining);
  /** What the date comes to this time, when that is less than its price. */
  let comesTo: Decimal | null = null;
  if (input.pinAmount != null && owed && !paidRows.length) owed = comesTo = new Decimal(input.pinAmount);

  let amount: Decimal;
  if (input.expenseId) {
    const [expense] = await tx.select().from(expenses).where(and(
      eq(expenses.id, input.expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType),
    )).limit(1).for("update");
    if (!expense) throw new TRPCError({ code: "NOT_FOUND", message: "العملية دي مش موجودة." });
    const size = new Decimal(expense.amount);
    if (!canPayCashflow(schedule, expense, byHand)) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "العملية دي مش فلوس " + (row.direction === "in" ? "داخلة" : "خارجة") + " مناسبة للالتزام وصاحبه." });
    }
    // A locking read sees allocations committed while this transaction waited for the expense lock.
    // Its earlier per-date read may already have created an older repeatable-read snapshot.
    const allocated = await tx.select({ amount: cashflowSettlements.amount }).from(cashflowSettlements).where(and(
      eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.expenseId, expense.id),
    )).for("update");
    if (requireUnallocated && allocated.length) {
      throw new TRPCError({ code: "CONFLICT", message: "العملية دي اتربطت بالفعل." });
    }
    const free = size.minus(allocated.reduce((sum, allocation) => sum.plus(allocation.amount), new Decimal(0)));
    if (free.lte(0)) throw new TRPCError({ code: "CONFLICT", message: "العملية دي متوزعة كلها على مواعيد تانية." });
    const wholeOfIt = owed !== null && input.amount == null && byHand && !allocated.length && row.kind !== "debt" && row.shape !== "balance"
      && (REPRICEABLE.has(row.kind) || row.amountVaries || free.minus(owed).abs().lte(owed.times(LINK_DRIFT)));
    if (wholeOfIt) {
      owed = free;
      comesTo = paid.plus(free);
    }
    amount = new Decimal(input.amount ?? Decimal.min(free, owed ?? free));
    if (amount.gt(free)) throw new TRPCError({ code: "BAD_REQUEST", message: "المبلغ أكبر من اللي فاضل من العملية." });
  } else {
    if (!input.clientRequestId && paidRows.some((paidRow) => paidRow.expenseId === null)) throw new TRPCError({ code: "CONFLICT", message: "الموعد ده اتقال إنه اتدفع قبل كده." });
    if (input.amount === undefined || input.amount === null) {
      if (!owed) throw new TRPCError({ code: "BAD_REQUEST", message: "قول دفعت كام." });
      amount = owed;
    } else {
      amount = new Decimal(input.amount);
    }
  }
  if (amount.lte(0)) throw new TRPCError({ code: "BAD_REQUEST", message: "المبلغ لازم يكون أكبر من صفر." });
  if (owed && amount.gt(owed)) {
    if (!input.acceptMore) throw new TRPCError({ code: "BAD_REQUEST", message: "المبلغ أكبر من المطلوب في الموعد ده." });
  }
  const [inserted] = await tx.insert(cashflowSettlements).values({
    userId: user.userId,
    userType: user.userType,
    cashflowId: input.cashflowId,
    dueDay: input.dueDay,
    expenseId: input.expenseId ?? null,
    amount: amount.toFixed(2),
    source: input.expenseId ? "linked" : "declared",
    matchedBy: input.matchedBy ?? "user",
    closesDue: comesTo !== null && comesTo.lt(occurrence.amount ?? 0),
    clientRequestId: input.expenseId ? null : input.clientRequestId ?? null,
  });
  return { id: Number(inserted.insertId), amount: amount.toNumber() };
}

export async function unsettle(user: CoachUser, settlementId: number): Promise<void> {
  await db.transaction((tx) => dropSettlements(tx, user, eq(cashflowSettlements.id, settlementId)));
}

/** Removes payments of dates. A date that comes to less because one of its payments closed it asks for its price again. */
async function dropSettlements(tx: SettlementWriter, user: CoachUser, which: SQL): Promise<void> {
  const mine = and(eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType));
  const gone = await tx.select({ id: cashflowSettlements.id, cashflowId: cashflowSettlements.cashflowId, dueDay: cashflowSettlements.dueDay })
    .from(cashflowSettlements).where(and(mine, which));
  if (!gone.length) return;
  await tx.delete(cashflowSettlements).where(and(mine, inArray(cashflowSettlements.id, gone.map((item) => item.id))));
  for (const { cashflowId, dueDay } of gone) await reopenPrice(tx, user, cashflowId, dueDay);
}

/** The date is no longer closed by what was paid: it comes to its price, or to the amount the person gives it. */
export async function reopenPrice(tx: Pick<typeof db, "update">, user: CoachUser, cashflowId: number, dueDay: string): Promise<void> {
  await tx.update(cashflowSettlements).set({ closesDue: false }).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
    eq(cashflowSettlements.cashflowId, cashflowId), eq(cashflowSettlements.dueDay, dueDay), eq(cashflowSettlements.closesDue, true),
  ));
}

export async function listSettlements(user: CoachUser, fromDay: string, toDay?: string) {
  return db.select({
    id: cashflowSettlements.id, source: cashflowSettlements.source,
    cashflowId: cashflowSettlements.cashflowId, dueDay: cashflowSettlements.dueDay, amount: cashflowSettlements.amount, expenseId: cashflowSettlements.expenseId,
    closesDue: cashflowSettlements.closesDue,
  }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), gte(cashflowSettlements.dueDay, fromDay),
    ...(toDay ? [lte(cashflowSettlements.dueDay, toDay)] : []),
  ));
}

/**
 * SQL predicates matching historical pre-`startDay` settlements of counted repeating schedules so windowed callers of
 * `occurrences()` keep accurate installment counts after a due-day move.
 */
export function historicalSettlementConditions(
  rows: ReadonlyArray<Pick<ScheduleRow, "id" | "recurrence" | "startDay" | "shape" | "occurrenceCount">>,
): SQL[] {
  return rows
    .filter((row) => row.occurrenceCount != null && row.startDay && isCalendarDay(row.startDay) && row.recurrence !== "once" && row.shape !== "schedule")
    .map((row) => and(eq(cashflowSettlements.cashflowId, row.id), lt(cashflowSettlements.dueDay, row.startDay!))!);
}

/**
 * Settlements in `[fromDay, toDay]` plus any pre-`startDay` settlements of counted repeating schedules and any dates
 * moved into the window by an override, in a single query.
 */
export async function listSettlementsForSchedules(
  user: CoachUser,
  rows: ReadonlyArray<Pick<ScheduleRow, "id" | "recurrence" | "startDay" | "shape" | "occurrenceCount" | "overrides">>,
  fromDay: string,
  toDay?: string,
) {
  const windowCond = toDay
    ? and(gte(cashflowSettlements.dueDay, fromDay), lte(cashflowSettlements.dueDay, toDay))!
    : gte(cashflowSettlements.dueDay, fromDay);
  const extra: SQL[] = [
    ...historicalSettlementConditions(rows),
    ...rows.flatMap((row) =>
      (row.overrides ?? [])
        .filter((item) => item.action === "move" && item.dueDay && isCalendarDay(item.dueDay) && item.newDay && item.newDay >= fromDay && (!toDay || item.newDay <= toDay))
        .map((item) => and(eq(cashflowSettlements.cashflowId, row.id), eq(cashflowSettlements.dueDay, item.dueDay))!),
    ),
  ];
  return db.select({
    id: cashflowSettlements.id, source: cashflowSettlements.source,
    cashflowId: cashflowSettlements.cashflowId, dueDay: cashflowSettlements.dueDay, amount: cashflowSettlements.amount, expenseId: cashflowSettlements.expenseId,
    closesDue: cashflowSettlements.closesDue,
  }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
    extra.length ? or(windowCond, ...extra) : windowCond,
  ));
}

/** The due dates in [from, to] with what was paid toward each. */
export async function upcoming(user: CoachUser, from: string, to: string, today = businessDateKey()): Promise<Occurrence[]> {
  const rows = await listCashflows(user);
  const settlements = await listSettlementsForSchedules(user, rows, from, to);
  return occurrences(rows, settlements, from, to, today);
}

async function balancesNow(user: CoachUser, wallets: Array<{ id: number; balance: string | null; observedAt: Date | null; source: string | null }>) {
  const now = await walletBalancesNow(user, wallets.map((wallet) => ({ id: wallet.id, balance: wallet.balance, balanceObservedAt: wallet.observedAt, balanceSource: wallet.source })));
  return wallets.map((wallet) => ({
    balance: now.get(wallet.id)?.now ?? wallet.balance, observedAt: wallet.observedAt,
    given: balanceGiven({ balance: wallet.balance, balanceObservedAt: wallet.observedAt, balanceSource: wallet.source }),
  }));
}

/** How far back a payment is read for [position]: past the year an unpaid date stays owed. */
export const POSITION_LOOKBACK_DAYS = 410;

/**
 * What the records say is free until the next payday (api/services/coach/schedule.ts#cashPosition). `read`: the schedules
 * and what paid them since `POSITION_LOOKBACK_DAYS` ago, when the caller has them already.
 */
export async function position(user: CoachUser, now = new Date(), read?: { rows: ScheduleRow[]; settlements: SettlementRow[] }): Promise<CashPosition> {
  const today = businessDateKey(now);
  const policy = (await getSystemSettings()).capture_financial_version === "cashflow-v1" ? await walletBalancePolicies(user) : null;
  const [loaded, unpaid, wallets, profile] = await Promise.all([
    read ? Promise.resolve({ schedules: read.rows, settlements: read.settlements }) : loadCashflowsAndSettlements(user, addDays(today, -POSITION_LOOKBACK_DAYS)),
    db.select({ cashflowId: commitmentQuestions.cashflowId, dueDay: commitmentQuestions.dueDay }).from(commitmentQuestions).where(and(
      eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType), eq(commitmentQuestions.status, "skipped"),
      inArray(commitmentQuestions.answer, ["not_yet", "not_yet_final"]), gte(commitmentQuestions.dueDay, addDays(today, -POSITION_LOOKBACK_DAYS)),
    )),
    db.select({ id: userWallets.id, balance: userWallets.balance, observedAt: userWallets.balanceObservedAt, source: userWallets.balanceSource }).from(userWallets)
      .where(and(eq(userWallets.userId, user.userId), eq(userWallets.userType, user.userType))),
    getProfileSnapshot({ userId: user.userId, userType: user.userType }).catch(() => null),
  ]);
  const { schedules: rows, settlements } = loaded;
  return cashPosition({
    today, salaryDay: profile?.salaryDay ?? null, rows, settlements,
    // Each balance as it stands now: the last one known moved by the transactions after it (services/wallet-balance-now.ts).
    wallets: await balancesNow(user, wallets.filter((wallet) => !policy?.creditWalletIds.has(wallet.id))),
    // An unpaid date stays owed for a year (docs/decisions/0051-commitments-ecosystem.md).
    overdueLookbackDays: 400,
    saidUnpaid: new Set(unpaid.map((item) => `${item.cashflowId}:${item.dueDay}`)),
  });
}

/** How many days before a due date, and after it, a payment of it is looked for, and how many rows of that span are read. */
const EARLY_PAYMENT_DAYS = 10;
const LATE_PAYMENT_DAYS = 62;
const PAYMENT_ROWS = 1000;
/** Words in a title that name no commitment. */
const TITLE_NOISE = new Set(["قسط", "اقساط", "فاتوره", "اشتراك", "مصاريف", "سلفه", "دفعه"]);
/** The words of a text without the article: «الإيجار» and «ايجار» are one word. */
const plainWords = (text: string): string[] => foldName(text).split(" ").map((word) => word.replace(/^(?:وال|بال|لل|ال)(?=\p{L}{3,})/u, ""));

/**
 * Recorded payments that may have paid a due date, for the person to say "it was this one": from ten days before the
 * date to today (two months after it at most; the last two months for a debt with no date), with room left to allocate, that carry a sign of it: what is owed to the pound, its very person, a word
 * of its title, or its filing at close to its amount. One that names another person needs close to the amount and a word
 * or the filing. Offered, never linked here. The closest to the date come first.
 */
export async function suggestPayments(user: CoachUser, occurrence: Occurrence, filing?: { category: string; subCategory: string }) {
  const day = occurrence.effectiveDay ?? occurrence.dueDay;
  const today = businessDateKey();
  const last = !occurrence.undated && addDays(day, LATE_PAYMENT_DAYS) < today ? addDays(day, LATE_PAYMENT_DAYS) : today;
  const first = occurrence.undated ? addDays(today, -LATE_PAYMENT_DAYS) : addDays(day < today ? day : today, -EARLY_PAYMENT_DAYS);
  const from = startOfBusinessDay(new Date(`${first}T12:00:00Z`));
  const to = startOfBusinessDay(new Date(`${addDays(last, 1)}T12:00:00Z`));
  const rows = await db.select().from(expenses).where(and(
    eq(expenses.userId, user.userId), eq(expenses.userType, user.userType), gte(expenses.date, from), lt(expenses.date, to),
    eq(expenses.status, "confirmed"),
  )).orderBy(desc(expenses.date)).limit(PAYMENT_ROWS);
  const words = plainWords(occurrence.title).filter((word) => word.length >= 3 && !TITLE_NOISE.has(word));
  const fitting = rows.filter((row) => canPayCashflow(occurrence, row, true));
  const allocated = fitting.length ? await db.select({ expenseId: cashflowSettlements.expenseId, total: sql<string>`SUM(${cashflowSettlements.amount})` })
    .from(cashflowSettlements).where(and(eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
      inArray(cashflowSettlements.expenseId, fitting.map((row) => row.id))))
    .groupBy(cashflowSettlements.expenseId) : [];
  const used = new Map(allocated.map((row) => [row.expenseId, row.total]));
  const owed = occurrence.remaining === null ? null : new Decimal(occurrence.remaining);
  return fitting
    .map((row) => {
      const available = Decimal.max(0, new Decimal(row.amount).minus(used.get(row.id) ?? 0));
      const said = new Set(plainWords(`${row.description ?? ""} ${row.rawText ?? ""}`));
      const samePerson = occurrence.contactId != null && row.contactId === occurrence.contactId;
      const sameFiling = filing !== undefined && row.category === filing.category && row.subCategory === filing.subCategory;
      const near = owed === null || occurrence.estimated || available.minus(owed).abs().lte(owed.times(LINK_DRIFT));
      const sharedWord = words.find((word) => said.has(word)) ?? null;
      const someoneElse = occurrence.contactId != null && row.contactId != null && !samePerson;
      const sameAmount = owed !== null && !occurrence.estimated && available.eq(owed);
      return {
        id: row.id, description: row.description, category: row.category, date: row.date, type: row.type,
        amount: Number(row.amount),
        available: available.toNumber(),
        sameAmount, sharedWord,
        likely: someoneElse ? near && (sameFiling || sharedWord !== null) : sameAmount || sharedWord !== null || samePerson || (sameFiling && near),
        distance: Math.abs(daysBetween(day, businessDateKey(row.date))),
      };
    })
    .filter((row) => row.available > 0 && row.likely)
    .sort((a, b) => Number(b.sameAmount) - Number(a.sameAmount) || a.distance - b.distance)
    .slice(0, 5)
    .map((row) => ({
      id: row.id, description: row.description, category: row.category, date: row.date, type: row.type,
      amount: row.amount, available: row.available, sameAmount: row.sameAmount, sharedWord: row.sharedWord,
    }));
}

/**
 * An edited ledger row releases incompatible allocations (direction, contact, kind or status, or a business entry on a debt).
 * When the entry's amount is corrected downwards, valid allocations are trimmed to the new amount (oldest due date
 * kept first, any closing flag cleared so the date becomes partly paid) instead of dropping the link altogether.
 * Called inside the edit's transaction.
 */
export async function reconcileSettlementsOf(
  tx: SettlementWriter,
  user: CoachUser,
  expenseId: number,
): Promise<void> {
  const [payment] = await tx.select().from(expenses).where(and(eq(expenses.id, expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType))).limit(1);
  if (!payment) return releaseSettlementsOf(tx, user, [expenseId]);
  // The loan a debt began with holds as much of the debt as it now says, or none when it is no longer that loan.
  const [debt] = await tx.select().from(scheduledCashflows).where(and(scope(user), eq(scheduledCashflows.kind, "debt"), eq(scheduledCashflows.originExpenseId, expenseId))).limit(1);
  if (debt) {
    const total = plannedDebtTotal(debt);
    const holds = isLoanRow(payment, debt.direction === "in" ? "outgoing" : "incoming") && (payment.contactId === null || payment.contactId === debt.contactId);
    const recorded = holds && total !== null ? Decimal.min(total, new Decimal(payment.amount).abs()) : new Decimal(0);
    await tx.update(scheduledCashflows).set({ openingRecorded: recorded.toFixed(2) }).where(and(scope(user), eq(scheduledCashflows.id, debt.id)));
  }
  const allocations = await tx.select({
    id: cashflowSettlements.id,
    cashflowId: cashflowSettlements.cashflowId,
    dueDay: cashflowSettlements.dueDay,
    amount: cashflowSettlements.amount,
    matchedBy: cashflowSettlements.matchedBy,
    closesDue: cashflowSettlements.closesDue,
    schedule: scheduledCashflows,
  }).from(cashflowSettlements)
    .innerJoin(scheduledCashflows, and(eq(scheduledCashflows.id, cashflowSettlements.cashflowId), scope(user))).where(and(
      eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.expenseId, expenseId),
    )).orderBy(cashflowSettlements.dueDay, cashflowSettlements.id);
  const invalid = allocations.filter((allocation) => !canPayCashflow(toScheduleRow(allocation.schedule), payment, allocation.matchedBy !== "auto"));
  if (invalid.length) await dropSettlements(tx, user, inArray(cashflowSettlements.id, invalid.map((allocation) => allocation.id)));
  const valid = allocations.filter((allocation) => !invalid.includes(allocation));
  const remaining = valid.reduce((sum, allocation) => sum.plus(allocation.amount), new Decimal(0));
  const newTotal = new Decimal(payment.amount);
  if (newTotal.lt(remaining)) {
    let budget = newTotal;
    const toDrop: number[] = [];
    for (const allocation of valid) {
      const alloc = new Decimal(allocation.amount);
      if (budget.lte(0)) {
        toDrop.push(allocation.id);
      } else if (budget.gte(alloc)) {
        budget = budget.minus(alloc);
      } else {
        await tx.update(cashflowSettlements).set({ amount: budget.toFixed(2), closesDue: false }).where(and(
          eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.id, allocation.id),
        ));
        await reopenPrice(tx, user, allocation.cashflowId, allocation.dueDay);
        budget = new Decimal(0);
      }
    }
    if (toDrop.length) await dropSettlements(tx, user, inArray(cashflowSettlements.id, toDrop));
  }
}

/**
 * A deleted ledger row pays nothing any more: its allocations go with it. A debt that began with it keeps standing, held
 * by the commitment alone. Called inside the delete's transaction.
 */
export async function releaseSettlementsOf(
  tx: SettlementWriter,
  user: CoachUser,
  expenseIds: number[],
): Promise<void> {
  if (!expenseIds.length) return;
  await dropSettlements(tx, user, inArray(cashflowSettlements.expenseId, expenseIds));
  await tx.update(scheduledCashflows).set({ originExpenseId: null, openingRecorded: "0.00" })
    .where(and(scope(user), eq(scheduledCashflows.kind, "debt"), inArray(scheduledCashflows.originExpenseId, expenseIds)));
}
