/**
 * Commitments and expected income (`scheduled_cashflows`) and what paid them (`cashflow_settlements`), for one user.
 * Every read and write is scoped to the user's id and type. A payment is linked to a due date only by the user
 * (a tap, or a confirmed draft in a call): a matching amount or word is offered as a suggestion, never linked on
 * its own, and the allocations of one expense never exceed it.
 */
import { TRPCError } from "@trpc/server";
import Decimal from "decimal.js";
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { cashflowSettlements, commitmentOverrides, commitmentScheduleItems, expenses, installmentPlans, scheduledCashflows, userContacts, userWallets } from "../../../db/schema";
import { businessDateKey, startOfBusinessDay } from "../../lib/app-time";
import { normalizeArabic } from "../../lib/unified-normalizer";
import { db } from "../../queries/connection";
import { getSystemSettings } from "../../lib/settings-cache";
import { walletBalancePolicies } from "../wallet-balance-policy";
import { walletBalancesNow } from "../wallet-balance-now";
import { financialMovement } from "../../../contracts/ledger-movement";
import { LOAN_CATEGORY, LOAN_SUBCATEGORY } from "../debt-ledger";
import { getProfileSnapshot } from "../finance-semantic-layer";
import { invalidateFinanceUserCache } from "../finance-semantic-layer/cache";
import { addDays, cashPosition, dueDays, isCalendarDay, occurrences, planRepriceOverrides, type CashPosition, type Occurrence, type ScheduleRow, type Shape } from "./schedule";

export type CashflowTx = Parameters<Parameters<typeof db.transaction>[0]>[0];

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
export async function withScheduleDetails(user: CoachUser, rows: ScheduleRow[], reader: Pick<typeof db, "select"> = db): Promise<ScheduleRow[]> {
  if (!rows.length) return rows;
  const ids = rows.map((row) => row.id);
  const owner = (table: typeof commitmentScheduleItems | typeof commitmentOverrides | typeof cashflowSettlements) =>
    and(eq(table.userId, user.userId), eq(table.userType, user.userType), inArray(table.cashflowId, ids));
  const [items, overrides, paid] = await Promise.all([
    reader.select().from(commitmentScheduleItems).where(owner(commitmentScheduleItems)),
    reader.select().from(commitmentOverrides).where(owner(commitmentOverrides)),
    rows.some((row) => row.amountVaries)
      ? reader.select({ cashflowId: cashflowSettlements.cashflowId, dueDay: cashflowSettlements.dueDay, amount: cashflowSettlements.amount })
        .from(cashflowSettlements).where(owner(cashflowSettlements)).orderBy(desc(cashflowSettlements.dueDay)).limit(500)
      : Promise.resolve([]),
  ]);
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

export async function listCashflows(user: CoachUser): Promise<ScheduleRow[]> {
  const rows = await db.select({ schedule: scheduledCashflows, contactName: userContacts.name }).from(scheduledCashflows)
    .leftJoin(userContacts, and(eq(userContacts.id, scheduledCashflows.contactId), eq(userContacts.userId, user.userId), eq(userContacts.userType, user.userType)))
    .where(and(scope(user), inArray(scheduledCashflows.status, ["active", "paused"])))
    .orderBy(desc(scheduledCashflows.createdAt)).limit(200);
  return withScheduleDetails(user, rows.map((row) => toScheduleRow(row.schedule, row.contactName)));
}

/** Exact normalized names only: overlapping or duplicate names need the user's choice, never a fuzzy guess. */
export async function resolveCashflowContact(user: CoachUser, input: { id?: number; name?: string }) {
  const key = (name: string) => normalizeArabic(name).toLocaleLowerCase().replace(/\s+/g, " ");
  const rows = await db.select({ id: userContacts.id, name: userContacts.name, relation: userContacts.relation }).from(userContacts).where(and(
    eq(userContacts.userId, user.userId), eq(userContacts.userType, user.userType),
    ...(input.id !== undefined ? [eq(userContacts.id, input.id)] : []),
  ));
  const matches = input.name ? rows.filter((row) => key(row.name) === key(input.name!)) : rows;
  if (matches.length > 1) return { error: "الاسم ده متسجل أكتر من مرة. اسأل مين المقصود من الاختيارات، من غير تخمين ولا قراءة أرقام الأشخاص.", choices: matches.slice(0, 10).map((row) => ({ contact_id: row.id, name: row.name, relation: row.relation })) };
  if (!matches.length) return input.id !== undefined
    ? { error: "الشخص ده مش موجود بالاسم والرقم دول في جهات اتصالك. راجع الشخص قبل المسودة." }
    : { contact: null };
  return { contact: matches[0] };
}

type Payment = Pick<typeof expenses.$inferSelect, "amount" | "type" | "category" | "subCategory" | "contactId" | "businessId" | "status" | "parsedMetadata">;
type Payable = Pick<ScheduleRow, "kind" | "direction" | "contactId">;

/** Used by suggestions, confirmation and edits: a transfer's direction is never inferred from its positive size. */
export function canPayCashflow(schedule: Payable, payment: Payment): boolean {
  if (payment.status !== "confirmed" || payment.businessId !== null || new Decimal(payment.amount).lte(0)) return false;
  const direction = (payment.parsedMetadata as { direction?: string } | null)?.direction;
  const rightWay = payment.type === "transfer"
    ? direction === (schedule.direction === "in" ? "incoming" : "outgoing")
    : payment.type === (schedule.direction === "in" ? "income" : "expense");
  // The commitment's person is evidence, not a requirement: a bank transfer rarely carries the landlord's contact. A
  // payment that names someone else is still never theirs.
  if (!rightWay || (schedule.contactId != null && payment.contactId != null && payment.contactId !== schedule.contactId)) return false;
  const financial = financialMovement(payment);
  // Paying a credit card moves the user's own money: it is a card payment, never new spending.
  if (schedule.kind === "card" || financial?.kind === "card_payment") {
    return schedule.kind === "card" && financial?.kind === "card_payment";
  }
  if (financial?.excluded) return false;
  return schedule.kind !== "debt" || (financial ? financial.kind === "loan" : payment.category === LOAN_CATEGORY && payment.subCategory === LOAN_SUBCATEGORY);
}

async function assertOwned(user: CoachUser, input: Pick<CashflowInput, "installmentPlanId" | "contactId">): Promise<void> {
  if (input.installmentPlanId) {
    const [plan] = await db.select({ id: installmentPlans.id }).from(installmentPlans).where(and(
      eq(installmentPlans.id, input.installmentPlanId), eq(installmentPlans.userId, user.userId), eq(installmentPlans.userType, user.userType),
    )).limit(1);
    if (!plan) throw new TRPCError({ code: "NOT_FOUND", message: "خطة القسط دي مش موجودة." });
  }
  if (input.contactId) {
    const [contact] = await db.select({ id: userContacts.id }).from(userContacts).where(and(
      eq(userContacts.id, input.contactId), eq(userContacts.userId, user.userId), eq(userContacts.userType, user.userType),
    )).limit(1);
    if (!contact) throw new TRPCError({ code: "NOT_FOUND", message: "الشخص ده مش في جهات اتصالك." });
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
export async function createCashflow(user: CoachUser, input: CashflowInput, executor: CashflowTx | typeof db = db): Promise<{ id: number }> {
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
    originExpenseId: input.originExpenseId ?? null,
    remindDaysBefore: input.remindDaysBefore ?? null,
    remindHour: input.remindHour ?? null,
    remindersEnabled: input.remindersEnabled ?? true,
    clientRequestId: input.clientRequestId ?? null,
  });
  if (executor === db) {
    await invalidateFinanceUserCache(user.userId, user.userType).catch(() => undefined);
  }
  return { id: Number(inserted.insertId) };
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
  patch: Partial<Omit<CashflowInput, "source" | "installmentPlanId" | "parentId" | "originExpenseId" | "shape">> & { status?: "active" | "paused" | "ended" },
): Promise<void> {
  await assertOwned(user, { contactId: patch.contactId });
  if (patch.beneficiaryContactId) await assertOwned(user, { contactId: patch.beneficiaryContactId });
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
    const [changed] = await withScheduleDetails(user, [toScheduleRow({ ...row, ...set } as typeof row)], tx);
    assertDates(changed);
    const allocations = await tx.select().from(cashflowSettlements).where(and(
      eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.cashflowId, id),
    ));
    const paidByDay = new Map<string, Decimal>();
    for (const allocation of allocations) {
      paidByDay.set(allocation.dueDay, (paidByDay.get(allocation.dueDay) ?? new Decimal(0)).plus(allocation.amount));
      if (!dueDays(changed, allocation.dueDay, allocation.dueDay).length) throw new TRPCError({ code: "CONFLICT", message: "فيه سداد مربوط بالميعاد القديم. فكّ ربطه قبل تغيير الميعاد." });
      if (allocation.expenseId !== null) {
        const [payment] = await tx.select().from(expenses).where(and(eq(expenses.id, allocation.expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType))).limit(1);
        if (!payment || !canPayCashflow(changed, payment)) throw new TRPCError({ code: "CONFLICT", message: "التعديل ده مش متوافق مع السداد المربوط. فكّ ربط السداد الأول." });
      }
    }
    // A repeating commitment's new price applies to every unpaid date (past, today and future). Only dates that
    // already have a settlement keep the price they were billed at (an `amount` override), so a raise never reopens
    // paid months and a lower price never conflicts with them. A one-off amount or a debt is one amount: lowering it
    // below what was paid is still refused.
    const today = businessDateKey();
    const settledDays = new Set(paidByDay.keys());
    const repeatingPrice = set.amount !== undefined && set.amount !== null
      && row.recurrence !== "once" && row.kind !== "debt"
      && (row.shape === null || row.shape === "recurring" || row.shape === "fixed");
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
      for (const dueDay of plan.pinDays) {
        await tx.insert(commitmentOverrides).values({
          userId: user.userId, userType: user.userType, cashflowId: id, dueDay,
          action: "amount", newDay: null, amount: new Decimal(row.amount!).toFixed(2),
        }).onDuplicateKeyUpdate({ set: { action: "amount" } });
      }
      for (const dueDay of plan.pinnedSettledDays) paidByDay.delete(dueDay);
      if (plan.clearOverrideIds.length) {
        await tx.delete(commitmentOverrides).where(and(
          eq(commitmentOverrides.userId, user.userId), eq(commitmentOverrides.userType, user.userType),
          eq(commitmentOverrides.cashflowId, id), inArray(commitmentOverrides.id, plan.clearOverrideIds),
        ));
      }
    }
    if (changed.amount !== null && [...paidByDay.values()].some((paid) => paid.gt(changed.amount!))) throw new TRPCError({ code: "CONFLICT", message: "المبلغ الجديد أقل من السداد المربوط. راجع السداد الأول." });
    await tx.update(scheduledCashflows).set(set).where(and(scope(user), eq(scheduledCashflows.id, id)));
  });
  await invalidateFinanceUserCache(user.userId, user.userType).catch(() => undefined);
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
  /** The date's amount becomes this before it is paid: a bill that varies, or a price that moved (`decideMatch`). */
  pinAmount?: number | null;
};

/** Kinds whose amount moves from time to time without being another commitment. */
const REPRICEABLE = new Set(["subscription", "bill"]);

/**
 * Sets one unpaid date's amount to what was paid, as an `amount` override (the same exception the calendar writes).
 * Only on a date nobody has paid yet and that the person did not move; a later price for the whole commitment is
 * `updateCashflow`'s.
 */
async function pinDueAmount(tx: CashflowTx, user: CoachUser, cashflowId: number, dueDay: string, amount: Decimal): Promise<void> {
  const [paid] = await tx.select({ id: cashflowSettlements.id }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
    eq(cashflowSettlements.cashflowId, cashflowId), eq(cashflowSettlements.dueDay, dueDay),
  )).limit(1);
  if (paid || amount.lte(0)) return;
  const [existing] = await tx.select({ action: commitmentOverrides.action }).from(commitmentOverrides).where(and(
    eq(commitmentOverrides.userId, user.userId), eq(commitmentOverrides.userType, user.userType),
    eq(commitmentOverrides.cashflowId, cashflowId), eq(commitmentOverrides.dueDay, dueDay),
  )).limit(1);
  if (existing && existing.action !== "amount") return;
  const values = { action: "amount", newDay: null, amount: amount.toFixed(2) };
  await tx.insert(commitmentOverrides).values({ userId: user.userId, userType: user.userType, cashflowId, dueDay, ...values })
    .onDuplicateKeyUpdate({ set: values });
}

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

/** `settle` inside a transaction the caller holds, so a commitment and its earlier payments are saved together. */
export async function settleInTx(tx: CashflowTx, user: CoachUser, input: SettlementInput, requireUnallocated = false) {
  const [row] = await tx.select().from(scheduledCashflows).where(and(scope(user), eq(scheduledCashflows.id, input.cashflowId))).limit(1).for("update");
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الالتزام ده مش موجود." });
  if (!isCalendarDay(input.dueDay)) throw new TRPCError({ code: "BAD_REQUEST", message: "اليوم ده مش من مواعيد الالتزام ده." });
  let pin = input.pinAmount != null ? new Decimal(input.pinAmount) : null;
  if (!pin && input.expenseId && input.amount == null && (input.matchedBy ?? "user") !== "auto" && (REPRICEABLE.has(row.kind) || row.amountVaries)) {
    // A person linking a charge to a subscription or a bill says it is that date's payment, at whatever it came to.
    const [charge] = await tx.select({ amount: expenses.amount }).from(expenses).where(and(
      eq(expenses.id, input.expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType),
    )).limit(1);
    const [spread] = await tx.select({ id: cashflowSettlements.id }).from(cashflowSettlements).where(and(
      eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.expenseId, input.expenseId),
    )).limit(1);
    if (charge && !spread) pin = new Decimal(charge.amount).abs();
  }
  if (pin) await pinDueAmount(tx, user, input.cashflowId, input.dueDay, pin);
  const [schedule] = await withScheduleDetails(user, [toScheduleRow(row)], tx);
  if (!dueDays(schedule, input.dueDay, input.dueDay).length) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "اليوم ده مش من مواعيد الالتزام ده." });
  }
  const paidRows = await tx.select({ amount: cashflowSettlements.amount, expenseId: cashflowSettlements.expenseId }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
    eq(cashflowSettlements.cashflowId, input.cashflowId), eq(cashflowSettlements.dueDay, input.dueDay),
  ));
  const paid = paidRows.reduce((sum, paidRow) => sum.plus(paidRow.amount), new Decimal(0));
  // What this date owes: its own override or item amount, a debt's total, or the row's amount.
  const [occurrence] = occurrences([{ ...schedule, status: "active" }], [], input.dueDay, input.dueDay, input.dueDay)
    .filter((item) => item.dueDay === input.dueDay);
  const due = occurrence?.amount != null && !occurrence.estimated ? new Decimal(occurrence.amount) : row.amount === null ? null : new Decimal(row.amount);
  const owed = due ? Decimal.max(0, due.minus(paid)) : null;
  if (owed?.isZero() || (due === null && paidRows.length > 0)) {
    throw new TRPCError({ code: "CONFLICT", message: "الموعد ده متسدد بالفعل." });
  }

  let amount: Decimal;
  if (input.expenseId) {
    const [expense] = await tx.select().from(expenses).where(and(
      eq(expenses.id, input.expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType),
    )).limit(1).for("update");
    if (!expense) throw new TRPCError({ code: "NOT_FOUND", message: "العملية دي مش موجودة." });
    const size = new Decimal(expense.amount);
    if (!canPayCashflow(schedule, expense)) {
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
    amount = new Decimal(input.amount ?? Decimal.min(free, owed ?? free));
    if (amount.gt(free)) throw new TRPCError({ code: "BAD_REQUEST", message: "المبلغ أكبر من اللي فاضل من العملية." });
  } else {
    if (paidRows.some((paidRow) => paidRow.expenseId === null)) throw new TRPCError({ code: "CONFLICT", message: "الموعد ده اتقال إنه اتدفع قبل كده." });
    if (input.amount === undefined || input.amount === null) {
      if (!owed) throw new TRPCError({ code: "BAD_REQUEST", message: "قول دفعت كام." });
      amount = owed;
    } else {
      amount = new Decimal(input.amount);
    }
  }
  if (amount.lte(0)) throw new TRPCError({ code: "BAD_REQUEST", message: "المبلغ لازم يكون أكبر من صفر." });
  if (owed && amount.gt(owed)) throw new TRPCError({ code: "BAD_REQUEST", message: "المبلغ أكبر من المطلوب في الموعد ده." });
  const [inserted] = await tx.insert(cashflowSettlements).values({
    userId: user.userId,
    userType: user.userType,
    cashflowId: input.cashflowId,
    dueDay: input.dueDay,
    expenseId: input.expenseId ?? null,
    amount: amount.toFixed(2),
    source: input.expenseId ? "linked" : "declared",
    matchedBy: input.matchedBy ?? "user",
  });
  return { id: Number(inserted.insertId), amount: amount.toNumber() };
}

export async function unsettle(user: CoachUser, settlementId: number): Promise<void> {
  await db.delete(cashflowSettlements).where(and(
    eq(cashflowSettlements.id, settlementId), eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
  ));
}

export async function listSettlements(user: CoachUser, fromDay: string, toDay?: string) {
  return db.select({
    id: cashflowSettlements.id, source: cashflowSettlements.source,
    cashflowId: cashflowSettlements.cashflowId, dueDay: cashflowSettlements.dueDay, amount: cashflowSettlements.amount, expenseId: cashflowSettlements.expenseId,
  }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), gte(cashflowSettlements.dueDay, fromDay),
    ...(toDay ? [lte(cashflowSettlements.dueDay, toDay)] : []),
  ));
}

/** The due dates in [from, to] with what was paid toward each. */
export async function upcoming(user: CoachUser, from: string, to: string, today = businessDateKey()): Promise<Occurrence[]> {
  const [rows, settlements] = await Promise.all([listCashflows(user), listSettlements(user, from, to)]);
  return occurrences(rows, settlements, from, to, today);
}

/** What the records say is free until the next payday (api/services/coach/schedule.ts#cashPosition). */
async function balancesNow(user: CoachUser, wallets: Array<{ id: number; balance: string | null; observedAt: Date | null }>) {
  const now = await walletBalancesNow(user, wallets.map((wallet) => ({ id: wallet.id, balance: wallet.balance, balanceObservedAt: wallet.observedAt })));
  return wallets.map((wallet) => ({ ...wallet, balance: now.get(wallet.id)?.now ?? wallet.balance }));
}

export async function position(user: CoachUser, now = new Date()): Promise<CashPosition> {
  const today = businessDateKey(now);
  const policy = (await getSystemSettings()).capture_financial_version === "cashflow-v1" ? await walletBalancePolicies(user) : null;
  const [rows, settlements, wallets, profile] = await Promise.all([
    listCashflows(user),
    listSettlements(user, addDays(today, -410)),
    db.select({ id: userWallets.id, balance: userWallets.balance, observedAt: userWallets.balanceObservedAt }).from(userWallets)
      .where(and(eq(userWallets.userId, user.userId), eq(userWallets.userType, user.userType))),
    getProfileSnapshot({ userId: user.userId, userType: user.userType }).catch(() => null),
  ]);
  return cashPosition({
    today, salaryDay: profile?.salaryDay ?? null, rows, settlements,
    // Each balance as it stands now: the last one known moved by the transactions after it (services/wallet-balance-now.ts).
    wallets: await balancesNow(user, wallets.filter((wallet) => !policy?.creditWalletIds.has(wallet.id))),
    // An unpaid date stays owed for a year (docs/decisions/0051-commitments-ecosystem.md).
    overdueLookbackDays: 400,
  });
}

/**
 * Recorded payments that may have paid a due date: the user's own expenses within a week of it, not refunds, with
 * room left to allocate, whose available amount is what is owed or whose words share one with the schedule's title.
 * A contact-linked commitment instead requires that exact contact. Offered to the user; never linked here.
 */
export async function suggestPayments(user: CoachUser, occurrence: Occurrence) {
  const from = startOfBusinessDay(new Date(`${addDays(occurrence.dueDay, -7)}T12:00:00Z`));
  const to = startOfBusinessDay(new Date(`${addDays(occurrence.dueDay, 8)}T12:00:00Z`));
  const rows = await db.select()
    .from(expenses).where(and(
      eq(expenses.userId, user.userId), eq(expenses.userType, user.userType), gte(expenses.date, from), lte(expenses.date, to),
    )).orderBy(desc(expenses.date)).limit(60);
  const words = occurrence.title.split(/\s+/).filter((word) => word.length >= 3);
  const allocated = rows.length ? await db.select({ expenseId: cashflowSettlements.expenseId, total: sql<string>`SUM(${cashflowSettlements.amount})` })
    .from(cashflowSettlements).where(and(eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
      inArray(cashflowSettlements.expenseId, rows.map((row) => row.id))))
    .groupBy(cashflowSettlements.expenseId) : [];
  const used = new Map(allocated.map((row) => [row.expenseId, row.total]));
  return rows
    .filter((row) => canPayCashflow(occurrence, row))
    .map((row) => ({
      id: row.id, description: row.description, category: row.category, date: row.date, type: row.type,
      amount: Number(row.amount),
      available: Decimal.max(0, new Decimal(row.amount).minus(used.get(row.id) ?? 0)).toNumber(),
      sameAmount: occurrence.remaining !== null && new Decimal(row.amount).minus(used.get(row.id) ?? 0).eq(occurrence.remaining),
      sharedWord: words.find((word) => `${row.description ?? ""} ${row.category ?? ""}`.includes(word)) ?? null,
    }))
    .filter((row) => row.available > 0 && (occurrence.contactId != null || row.sameAmount || row.sharedWord))
    .slice(0, 5);
}

/**
 * An edited ledger row releases incompatible allocations (direction, contact, kind, personal scope or status).
 * If the remaining valid allocations exceed its new size, it releases those too, for the user to link anew.
 * Called inside the edit's transaction.
 */
export async function reconcileSettlementsOf(
  tx: Pick<typeof db, "delete" | "select">,
  user: CoachUser,
  expenseId: number,
): Promise<void> {
  const [payment] = await tx.select().from(expenses).where(and(eq(expenses.id, expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType))).limit(1);
  if (!payment) return releaseSettlementsOf(tx, user, [expenseId]);
  const allocations = await tx.select({ id: cashflowSettlements.id, amount: cashflowSettlements.amount, schedule: scheduledCashflows }).from(cashflowSettlements)
    .innerJoin(scheduledCashflows, and(eq(scheduledCashflows.id, cashflowSettlements.cashflowId), scope(user))).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.expenseId, expenseId),
  ));
  const invalid = allocations.filter((allocation) => !canPayCashflow(toScheduleRow(allocation.schedule), payment));
  if (invalid.length) await tx.delete(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), inArray(cashflowSettlements.id, invalid.map((allocation) => allocation.id)),
  ));
  const remaining = allocations.filter((allocation) => !invalid.includes(allocation)).reduce((sum, allocation) => sum.plus(allocation.amount), new Decimal(0));
  if (new Decimal(payment.amount).lt(remaining)) await releaseSettlementsOf(tx, user, [expenseId]);
}

/** A deleted ledger row pays nothing any more: its allocations go with it. Called inside the delete's transaction. */
export async function releaseSettlementsOf(
  tx: Pick<typeof db, "delete">,
  user: CoachUser,
  expenseIds: number[],
): Promise<void> {
  if (!expenseIds.length) return;
  await tx.delete(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), inArray(cashflowSettlements.expenseId, expenseIds),
  ));
}
