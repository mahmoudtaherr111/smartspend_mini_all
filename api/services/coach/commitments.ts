/**
 * The commitments ecosystem (docs/decisions/0051-commitments-ecosystem.md): installments, schedules, open-ended bills
 * and income, debts with people and gam3eyas, each set up once with fixed fields, then paid by whatever the user
 * already records. This module creates and changes them, computes where each stands, records a payment for a due date,
 * links a recorded payment by the strict rules of ./matcher.ts, and keeps the questions the app asks when it opens.
 *
 * The ledger stays the only truth about money: a commitment never writes money unless the user pays from it ("دفعته"),
 * and a link only says which due date a ledger row paid (`cashflow_settlements`). Every read and write is scoped to the
 * user's id and type.
 *
 * One model of a commitment answers everything asked about it: its dates come from its rule (`./schedule.ts`), what was
 * paid is its settlements, each naming the ledger entry that paid or none, and what is left is the first minus the
 * second (`progressOf`). A person's balance adds the part of a debt no ledger entry carries
 * (`debtOpening` in ../debt-ledger.ts), so the commitment and the people screen say the same figure.
 */
import { TRPCError } from "@trpc/server";
import Decimal from "decimal.js";
import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  cashflowSettlements,
  commitmentHints,
  commitmentOverrides,
  commitmentQuestions,
  commitmentScheduleItems,
  expenses,
  ledgerCommitmentJobs,
  installmentPlans,
  pendingClarifications,
  scheduledCashflows,
  subscriptionCatalog,
  userContacts,
} from "../../../db/schema";
import { businessDateKey, shiftMonthKey } from "../../lib/app-time";
import { getFinancialMonthDayRange } from "../financial-month";
import { getSmartProfile } from "../user-profile-service";
import { getSystemSettings } from "../../lib/settings-cache";
import { CATEGORIES } from "../../../contracts/categories";
import { planNumber } from "../../../contracts/plan-features";
import { createLogger } from "../../lib/log";
import { db } from "../../queries/connection";
import { invalidateFinanceUserCache } from "../finance-semantic-layer/cache";
import {
  afterLedgerWrite, bumpStreakInTx, insertLedgerEntriesInTx, isDuplicateEntryError, ledgerEntriesByRequestId,
  updateLedgerEntry,
} from "../ledger-writer";
import { loadReadingLogItems } from "../recording/reading-log";
import { filedAsRead, readingItemFor, storedReadingItemId } from "../recording/saved-reading";
import { addDynamicContact } from "../user-profile-service";
import { GAM3EYA_SUBCATEGORY, LOAN_CATEGORY, LOAN_SUBCATEGORY, isLoanRow, plannedDebtTotal } from "../debt-ledger";
import {
  assertDebtInstallments,
  REMIND_AGAIN,
  canPayCashflow,
  cashflowByRequest,
  createCashflow,
  listSettlementsForSchedules,
  recognizeOpening,
  reopenPrice,
  settle,
  settleInTx,
  settleMatchedPayment,
  suggestPayments,
  toScheduleRow,
  unsettle,
  updateCashflow,
  withScheduleDetails,
  type CashflowKind,
  type CashflowTx,
  type CoachUser,
} from "./cashflows";
import { logoOf } from "../../lib/capture/brand-logos";
import { commitmentBrand } from "./commitment-brand";
import { decideMatch, learnedPhrase, matchTokens, sayHintOf, type MatchCommitment } from "./matcher";
import { isPaidCommitmentNarration } from "./recording-narration";
import { numberMentions } from "../../lib/understanding/numbers";
import { addDays, dueDays, hasEnd, isCalendarDay, occurrenceOn, occurrences, owedFromStart, passedWhileStopped, wholeSchedule, type Occurrence, type ScheduleRow, type SettlementRow, type Shape } from "./schedule";

const log = createLogger("commitments");

export const SHAPES = ["fixed", "schedule", "recurring", "balance", "gam3eya"] as const;
export const PAYMENT_METHODS = ["cash", "app", "auto_debit", "salary", "card"] as const;

/** Where a payment of a kind is filed, and as what movement. Names from contracts/categories.ts. */
export interface Filing {
  type: "expense" | "income" | "transfer";
  category: string;
  subCategory: string;
  movementKind?: "loan" | "gam3eya" | "card_payment";
}

/**
 * The default filing of a kind. Property installments go to «أقساط وفوايد» only through a property commitment the user
 * set up: a sentence that merely says "شقة" never lands there (the matcher needs the commitment and a strong sign).
 */
export function defaultFiling(kind: string, direction: "in" | "out"): Filing {
  if (kind === "debt") return { type: "transfer", category: LOAN_CATEGORY, subCategory: LOAN_SUBCATEGORY, movementKind: "loan" };
  if (kind === "gam3eya") return { type: "transfer", category: LOAN_CATEGORY, subCategory: GAM3EYA_SUBCATEGORY, movementKind: "gam3eya" };
  if (kind === "card") return { type: "transfer", category: LOAN_CATEGORY, subCategory: "تحويل بنكي", movementKind: "card_payment" };
  if (direction === "in") {
    if (kind === "salary") return { type: "income", category: "مرتب", subCategory: "مرتب أساسي" };
    if (kind === "freelance") return { type: "income", category: "عمل حر", subCategory: "مشروع" };
    return { type: "income", category: "دخل آخر", subCategory: "عام" };
  }
  switch (kind) {
    case "installment": case "loan": case "property": return { type: "expense", category: "أقساط وفوايد", subCategory: "أقساط" };
    case "school": return { type: "expense", category: "تعليم", subCategory: "مدرسة" };
    case "university": return { type: "expense", category: "تعليم", subCategory: "جامعة" };
    case "lessons": return { type: "expense", category: "تعليم", subCategory: "دروس خصوصية" };
    case "rent": return { type: "expense", category: "سكن", subCategory: "إيجار" };
    case "bill": return { type: "expense", category: "فواتير", subCategory: "عام" };
    case "subscription": return { type: "expense", category: "اشتراكات", subCategory: "عام" };
    default: return { type: "expense", category: "متنوعات", subCategory: "عام" };
  }
}

/** The filing of a commitment: its own category when set, else its kind's. */
export function filingOf(row: { kind: string; direction: string; category?: string | null; subCategory?: string | null }): Filing {
  const base = defaultFiling(row.kind, row.direction === "in" ? "in" : "out");
  if (base.movementKind || !row.category) return base;
  return { ...base, category: row.category, subCategory: row.subCategory || "عام" };
}

const DEFAULT_TITLES: Record<string, string> = {
  rent: "الإيجار", bill: "فاتورة", subscription: "اشتراك", school: "مصاريف المدرسة", university: "مصاريف الجامعة",
  lessons: "الدروس", installment: "قسط", loan: "قرض", property: "قسط الشقة", card: "كارت الائتمان", debt: "سلفة",
  gam3eya: "جمعية", salary: "المرتب", freelance: "شغل حر", other: "التزام",
};

export interface CommitmentFields {
  shape: Shape;
  kind: CashflowKind;
  title?: string | null;
  direction?: "in" | "out";
  provider?: string | null;
  catalogSlug?: string | null;
  contactId?: number | null;
  /** A person named in the form ("فريدة اختي", "محمد ابني"), made a contact when no id is given. */
  contactName?: string | null;
  contactRelation?: string | null;
  beneficiaryContactId?: number | null;
  beneficiaryName?: string | null;
  beneficiaryRelation?: string | null;
  amount?: number | null;
  amountVaries?: boolean;
  recurrence?: "once" | "weekly" | "monthly" | "yearly";
  intervalCount?: number;
  startDay?: string | null;
  endDay?: string | null;
  /** Fixed: installments in all; balance in installments: their number; gam3eya: months. */
  occurrenceCount?: number | null;
  /** Fixed: installments still owed, when the user says "فاضل كام" instead of the total. */
  remainingCount?: number | null;
  paidBeforeCount?: number | null;
  totalAmount?: number | null;
  /** Balance: once on `startDay`, installments, or on the person's own time. */
  repayment?: "once" | "installments" | "flexible";
  items?: Array<{ dueDay: string; amount: number; label?: string | null }>;
  /** Schedule: what was paid before today, settled as declared over the first items. */
  paidSoFar?: number | null;
  gam3eyaTurn?: number | null;
  /** A gam3eya with several shares: the turn of each (1 to 3 of them); `amount` is then one share's. */
  gam3eyaTurns?: number[] | null;
  paymentMethod?: (typeof PAYMENT_METHODS)[number] | null;
  category?: string | null;
  subCategory?: string | null;
  originExpenseId?: number | null;
  remindDaysBefore?: number | null;
  remindHour?: number | null;
  remindersEnabled?: boolean;
  source?: "user" | "voice" | "chat";
  /**
   * The app's key for this save, the same on every retry: a save whose answer was lost comes back with the commitment
   * the first try made instead of a second one.
   */
  clientRequestId?: string | null;
}

const bad = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });

async function personId(user: CoachUser, id: number | null | undefined, name: string | null | undefined, relation: string | null | undefined) {
  if (id) return id;
  const cleanName = name?.trim();
  if (!cleanName) return null;
  const added = await addDynamicContact(user.userId, user.userType, cleanName, relation?.trim() || "شخص معروف");
  return added?.contactId ?? null;
}

/** The Arabic category and subcategory a catalog subscription is filed under, from its ids in the taxonomy. */
export async function catalogFiling(slug: string): Promise<{ category: string; subCategory: string } | null> {
  const [row] = await db.select({ categoryId: subscriptionCatalog.categoryId, subCategoryId: subscriptionCatalog.subCategoryId })
    .from(subscriptionCatalog).where(eq(subscriptionCatalog.slug, slug)).limit(1);
  const category = row ? CATEGORIES.find((item) => item.id === row.categoryId) : undefined;
  const sub = category?.subcategories.find((item) => item.id === row?.subCategoryId);
  return category && sub ? { category: category.name_ar, subCategory: sub.name_ar } : null;
}

/** What a save returns: the commitment, its first payout, and the dates that had passed for the person to say which were paid. */
export interface CreatedCommitment {
  id: number;
  payoutId: number | null;
  past: Occurrence[];
}

/** The commitment a save under this key already made, with its gam3eya payout: what a retried save returns. */
async function madeByRequest(user: CoachUser, clientRequestId: string, reader: Pick<typeof db, "select"> = db): Promise<{ id: number; payoutId: number | null } | null> {
  const made = await cashflowByRequest(user, clientRequestId, reader);
  if (!made) return null;
  const [payout] = await reader.select({ id: scheduledCashflows.id }).from(scheduledCashflows).where(and(
    own(user), eq(scheduledCashflows.parentId, made.id), eq(scheduledCashflows.direction, "in"),
  )).orderBy(scheduledCashflows.id).limit(1);
  return { id: made.id, payoutId: payout?.id ?? null };
}

/**
 * Creates a commitment from its shape's fixed fields; a gam3eya also gets its payout row. The row, its dated items,
 * its payouts and what was paid before it are written in one transaction, so a failure leaves nothing behind for a
 * retry to duplicate; with a `clientRequestId`, a retry of a save that did finish returns that commitment.
 */
export async function createCommitment(user: CoachUser, input: CommitmentFields, plan?: string | null): Promise<CreatedCommitment> {
  const key = input.clientRequestId?.trim() || null;
  const saved = async (made: { id: number; payoutId: number | null }): Promise<CreatedCommitment> => ({ ...made, past: await datesToSettle(user, made.id, input) });
  if (key) {
    const made = await madeByRequest(user, key);
    if (made) return saved(made);
  }
  try {
    return await saved(await createCommitmentOnce(user, { ...input, clientRequestId: key }, plan));
  } catch (err) {
    // Two tries of one save at the same moment: the second insert meets the first's key.
    if (key && isDuplicateEntryError(err)) {
      const made = await madeByRequest(user, key);
      if (made) return saved(made);
    }
    throw err;
  }
}

/**
 * The dates of a commitment just added that had already passed and nobody said were paid: the form asks about them once
 * (`settlePast`). None when the person gave what they had paid so far (`restUnpaid`), and none for a debt due on one day: it is
 * entered because it is still owed.
 */
async function datesToSettle(user: CoachUser, id: number, input: CommitmentFields): Promise<Occurrence[]> {
  if (input.shape === "recurring" || (input.paidSoFar ?? 0) > 0 || (input.shape === "balance" && input.repayment !== "installments")) return [];
  const today = businessDateKey();
  return (await datesOf(user, id, today)).filter((item) => item.dueDay < today && item.paid === 0 && item.status === "overdue");
}

/** Every date of a commitment and of its payouts, with what was paid toward each. */
async function datesOf(user: CoachUser, id: number, today: string): Promise<Occurrence[]> {
  const rows = (await loadCommitments(user, { includeEnded: true, withPayoutsOf: id }));
  const settled = await settlementsOf(user, rows.map((row) => row.id));
  return [...schedulesOf(rows, settled, today).values()].flat();
}

/**
 * The answer to "which of these did you pay?" after adding a commitment with dates behind it: the ones named were paid
 * off the records, and the rest are unpaid, known to be, so nothing asks about them again.
 */
export async function settlePast(user: CoachUser, id: number, paid: Array<{ cashflowId: number; dueDay: string }>): Promise<void> {
  await ownedRow(user, id);
  const today = businessDateKey();
  const past = (await datesOf(user, id, today)).filter((item) => item.dueDay < today);
  const keyOf = (item: { cashflowId: number; dueDay: string }) => `${item.cashflowId}:${item.dueDay}`;
  const known = new Map(past.map((item) => [keyOf(item), item]));
  if (paid.some((item) => !known.has(keyOf(item)))) throw bad("اليوم ده مش من مواعيد الالتزام ده.");
  const named = new Set(paid.map(keyOf));
  await db.transaction(async (tx) => {
    for (const item of past) {
      if (item.status === "paid" || item.status === "skipped") continue;
      if (named.has(keyOf(item))) {
        await settleInTx(tx, user, { cashflowId: item.cashflowId, dueDay: item.dueDay, expenseId: null, amount: item.remaining, matchedBy: "user", clientRequestId: `past:${keyOf(item)}` });
        continue;
      }
      await knownUnpaid(tx, user, item);
    }
    await recognizeOpening(tx, user, id);
  });
  await invalidateFinanceUserCache(user.userId, user.userType).catch(() => undefined);
}

/** The person said this date is not paid (from past-date setup): it is owed, and nothing asks about it again. */
async function knownUnpaid(tx: CashflowTx, user: CoachUser, { cashflowId, dueDay }: { cashflowId: number; dueDay: string }): Promise<void> {
  const answer = { status: "skipped", answer: "not_yet_final", answeredAt: new Date() };
  await tx.insert(commitmentQuestions).values({
    userId: user.userId, userType: user.userType, kind: "due_check", dedupeKey: `due:${cashflowId}:${dueDay}`, cashflowId, dueDay, ...answer,
  }).onDuplicateKeyUpdate({ set: answer });
}

/** What was paid so far was given with the commitment: the dates behind it that this does not cover are unpaid. */
async function restUnpaid(tx: CashflowTx, user: CoachUser, id: number): Promise<void> {
  const [row] = await loadCommitments(user, { ids: [id], includeEnded: true }, tx);
  if (!row) return;
  const dates = wholeSchedule(row, await settlementsOf(user, [id], tx), businessDateKey());
  for (const item of dates) if (item.status === "overdue") await knownUnpaid(tx, user, item);
}

async function createCommitmentOnce(user: CoachUser, input: CommitmentFields, plan?: string | null): Promise<{ id: number; payoutId: number | null }> {
  const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
  const limit = planNumber(settings, plan, "commitments_active_limit");
  if (limit > 0) {
    const active = await db.select({ id: scheduledCashflows.id }).from(scheduledCashflows).where(and(
      eq(scheduledCashflows.userId, user.userId), eq(scheduledCashflows.userType, user.userType),
      eq(scheduledCashflows.status, "active"), isNull(scheduledCashflows.parentId),
    ));
    if (active.length >= limit) throw new TRPCError({ code: "FORBIDDEN", message: `باقتك فيها ${limit} التزامات شغالة. وقّف واحد أو رقّي باقتك.` });
  }
  const direction = input.direction ?? (["salary", "freelance"].includes(input.kind) ? "in" : "out");
  // A service only named, not picked ("Netflix" typed without tapping its logo, a commitment from another path):
  // linked to the catalog's entry so it has its logo and filing (decision 0074). The title stays as given; the call
  // names its draft with the catalog's name itself (`brandedTitle`), so the person hears what will be saved.
  const named = !input.catalogSlug && direction === "out" ? await commitmentBrand(input.kind, input.title, input.provider) : null;
  const catalogSlug = input.catalogSlug ?? named?.slug ?? null;
  const title = input.title?.trim() || DEFAULT_TITLES[input.kind] || "التزام";
  // A subscription picked from the catalog is filed under the catalog's own subcategory (Netflix under «منصات
  // مشاهدة»), not the kind's general «عام», unless the person chose a category themselves.
  const filedAs = !input.category && catalogSlug ? await catalogFiling(catalogSlug) : null;
  const contactId = await personId(user, input.contactId, input.contactName, input.contactRelation);
  const beneficiaryContactId = await personId(user, input.beneficiaryContactId, input.beneficiaryName, input.beneficiaryRelation);
  const base = {
    kind: input.kind,
    direction,
    title,
    certainty: input.kind === "freelance" ? "estimated" as const : "confirmed" as const,
    source: input.source ?? "user" as const,
    shape: input.shape,
    provider: input.provider?.trim() || null,
    catalogSlug,
    contactId,
    beneficiaryContactId,
    paymentMethod: input.paymentMethod ?? null,
    category: input.category ?? filedAs?.category ?? null,
    subCategory: input.subCategory ?? filedAs?.subCategory ?? null,
    originExpenseId: input.originExpenseId ?? null,
    remindDaysBefore: input.remindDaysBefore ?? null,
    remindHour: input.remindHour ?? null,
    remindersEnabled: input.remindersEnabled ?? true,
    intervalCount: Math.max(1, Math.floor(input.intervalCount ?? 1)),
    endDay: input.endDay ?? null,
  };
  const positive = (value: number | null | undefined) => value != null && value > 0;
  const key = input.clientRequestId ?? null;
  const created = await db.transaction(async (tx) => {
    let id: number;
    switch (input.shape) {
      case "fixed": {
        if (!positive(input.amount)) throw bad("اكتب القسط كام.");
        if (!input.startDay) throw bad("اختار ميعاد القسط الجاي.");
        const remaining = input.remainingCount ?? (input.occurrenceCount != null ? input.occurrenceCount - (input.paidBeforeCount ?? 0) : null);
        if (remaining == null || remaining < 1) throw bad("اكتب فاضل كام قسط.");
        const total = input.occurrenceCount ?? remaining + (input.paidBeforeCount ?? 0);
        ({ id } = await createCashflow(user, {
          ...base, amount: input.amount!, recurrence: input.recurrence ?? "monthly", startDay: input.startDay,
          occurrenceCount: total, paidBeforeCount: total - remaining, clientRequestId: key,
        }, tx));
        break;
      }
      case "schedule": {
        const items = (input.items ?? []).filter((item) => isCalendarDay(item.dueDay) && item.amount > 0);
        if (!items.length) throw bad("ضيف دفعة واحدة على الأقل بتاريخها ومبلغها.");
        if (new Set(items.map((item) => item.dueDay)).size !== items.length) throw bad("كل دفعة ليها يوم مختلف.");
        ({ id } = await createCashflow(user, { ...base, amount: null, recurrence: "once", startDay: null, clientRequestId: key }, tx));
        await tx.insert(commitmentScheduleItems).values(items.map((item) => ({
          userId: user.userId, userType: user.userType, cashflowId: id, dueDay: item.dueDay,
          amount: new Decimal(item.amount).toFixed(2), label: item.label?.trim() || null,
        })));
        if (positive(input.paidSoFar)) {
          await declarePaidSoFar(tx, user, id, new Decimal(input.paidSoFar!));
          await restUnpaid(tx, user, id);
        }
        break;
      }
      case "recurring": {
        if (!input.startDay) throw bad("اختار الميعاد الجاي.");
        if (!positive(input.amount) && !input.amountVaries) throw bad("اكتب المبلغ، أو اختار «بيتغير».");
        ({ id } = await createCashflow(user, {
          ...base, amount: positive(input.amount) ? input.amount! : null, amountVaries: input.amountVaries ?? false,
          recurrence: input.recurrence ?? "monthly", startDay: input.startDay, clientRequestId: key,
        }, tx));
        break;
      }
      case "balance": {
        if (!contactId) throw bad("اختار الشخص أو اكتب اسمه.");
        if (!positive(input.totalAmount)) throw bad("اكتب المبلغ كام.");
        const repayment = input.repayment ?? "flexible";
        if (repayment !== "flexible" && !input.startDay) throw bad("اختار الميعاد.");
        if (repayment === "installments" && (!positive(input.amount) || !input.occurrenceCount)) throw bad("اكتب القسط كام وعلى كام مرة.");
        if (positive(input.paidSoFar) && new Decimal(input.paidSoFar!).gte(input.totalAmount!)) throw bad("اللي اتدفع لازم يبقى أقل من المبلغ كله.");
        const installments = { shape: "balance" as const, totalAmount: input.totalAmount!, amount: input.amount ?? null, occurrenceCount: input.occurrenceCount ?? null };
        if (repayment === "installments") assertDebtInstallments(installments);
        ({ id } = await createCashflow(user, {
          ...base, kind: "debt", shape: "balance", totalAmount: input.totalAmount!, paidSoFar: input.paidSoFar ?? null,
          amount: repayment === "installments" ? input.amount! : repayment === "once" ? input.totalAmount! : null,
          recurrence: repayment === "installments" ? "monthly" : "once",
          startDay: repayment === "flexible" ? null : input.startDay!,
          occurrenceCount: repayment === "installments" ? input.occurrenceCount! : null, clientRequestId: key,
        }, tx));
        if (positive(input.paidSoFar)) {
          await declarePaidOnDates(tx, user, id, new Decimal(input.paidSoFar!));
          await restUnpaid(tx, user, id);
        }
        break;
      }
      case "gam3eya": {
        if (!positive(input.amount)) throw bad("اكتب قسط الجمعية كام.");
        if (!input.startDay) throw bad("اختار أول شهر وميعاد الدفع.");
        const months = input.occurrenceCount ?? 0;
        if (months < 2 || months > 60) throw bad("الجمعية من شهرين لحد 60 شهر.");
        // Shares («سهمين»): the person pays one share's amount per share every month and collects once per share, on
        // each share's own turn. One share is the usual gam3eya.
        const turns = [...new Set(input.gam3eyaTurns?.length ? input.gam3eyaTurns : [input.gam3eyaTurn ?? 0])].sort((a, b) => a - b);
        const shares = turns.length;
        if (shares > 3) throw bad("الجمعية لحد 3 أسهم.");
        if ((input.gam3eyaTurns?.length ?? 1) !== shares) throw bad("كل سهم ليه دور مختلف.");
        for (const turn of turns) if (turn < 1 || turn > months) throw bad(`دورك رقم من 1 لحد ${months}.`);
        const share = new Decimal(input.amount!);
        ({ id } = await createCashflow(user, {
          ...base, kind: "gam3eya", direction: "out", amount: share.times(shares).toNumber(), recurrence: "monthly", startDay: input.startDay,
          occurrenceCount: months, gam3eyaTurn: turns[0], clientRequestId: key,
        }, tx));
        const dates = dueDays({ shape: "gam3eya", recurrence: "monthly", startDay: input.startDay, endDay: null, occurrenceCount: months }, "1900-01-01", "2999-12-31");
        let payoutId: number | null = null;
        for (const turn of turns) {
          const { id: made } = await createCashflow(user, {
            ...base, kind: "gam3eya", direction: "in", title: shares > 1 ? `قبض ${title} (دور ${turn})` : `قبض ${title}`,
            amount: share.times(months).toNumber(), recurrence: "once", startDay: dates[turn - 1], shape: "recurring", parentId: id,
          }, tx);
          payoutId ??= made;
        }
        return { id, payoutId };
      }
    }
    // Made from a payment («ضيفه لالتزاماتي» on a transaction, decision 0066): that payment pays the first date, so
    // the commitment starts paid for this month and the next date is the one to remember.
    if (input.originExpenseId && input.startDay && (input.shape === "recurring" || input.shape === "fixed")) {
      // A payment already paying something else stays there; the commitment is still made.
      const [taken] = await tx.select({ id: cashflowSettlements.id }).from(cashflowSettlements).where(and(
        eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), eq(cashflowSettlements.expenseId, input.originExpenseId),
      )).limit(1);
      if (!taken) await settleInTx(tx, user, { cashflowId: id, dueDay: input.startDay, expenseId: input.originExpenseId, matchedBy: "user" }, true);
    }
    return { id, payoutId: null };
  });
  await invalidateFinanceUserCache(user.userId, user.userType).catch(() => undefined);
  return created;
}

/**
 * What was repaid of a debt before it was added: what the ledger already holds of it was linked with the debt, and the
 * rest is declared over its first open dates (its one undated "date" when flexible).
 */
async function declarePaidOnDates(tx: CashflowTx, user: CoachUser, cashflowId: number, amount: Decimal) {
  const [row] = await loadCommitments(user, { ids: [cashflowId], includeEnded: true }, tx);
  if (!row) return;
  const linked = await settlementsOf(user, [cashflowId], tx);
  let left = linked.reduce((rest, item) => rest.minus(item.amount), amount);
  for (const item of wholeSchedule(row, linked, businessDateKey())) {
    if (left.lte(0)) break;
    const pay = Decimal.min(left, new Decimal(item.remaining ?? 0));
    if (pay.lte(0)) continue;
    await settleInTx(tx, user, { cashflowId, dueDay: item.dueDay, expenseId: null, amount: pay.toNumber(), matchedBy: "user" });
    left = left.minus(pay);
  }
}

/** "اتدفع كام لحد النهارده" on a schedule: declared payments over the first items, oldest first. */
async function declarePaidSoFar(tx: CashflowTx, user: CoachUser, cashflowId: number, amount: Decimal) {
  const items = await tx.select().from(commitmentScheduleItems).where(and(
    eq(commitmentScheduleItems.userId, user.userId), eq(commitmentScheduleItems.userType, user.userType), eq(commitmentScheduleItems.cashflowId, cashflowId),
  )).orderBy(commitmentScheduleItems.dueDay);
  let left = amount;
  for (const item of items) {
    if (left.lte(0)) break;
    const pay = Decimal.min(left, new Decimal(item.amount ?? 0));
    if (pay.lte(0)) continue;
    await settleInTx(tx, user, { cashflowId, dueDay: item.dueDay, expenseId: null, amount: pay.toNumber(), matchedBy: "user" });
    left = left.minus(pay);
  }
}

const own = (user: CoachUser) => and(eq(scheduledCashflows.userId, user.userId), eq(scheduledCashflows.userType, user.userType));

async function ownedRow(user: CoachUser, id: number) {
  const [row] = await db.select().from(scheduledCashflows).where(and(own(user), eq(scheduledCashflows.id, id))).limit(1);
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الالتزام ده مش موجود." });
  return row;
}

/**
 * Stops, pauses or resumes a commitment; a gam3eya's payout follows it. Coming back, a rent or a bill skips the dates it
 * was stopped over (`updateCashflow`). What is owed in all keeps them, so when one of them is unpaid, `past` lists every
 * unpaid date behind for the person to say which they paid (`settlePast`).
 */
export async function setCommitmentStatus(user: CoachUser, id: number, status: "active" | "paused" | "ended"): Promise<{ past: Occurrence[] }> {
  const today = businessDateKey();
  const before = status === "active" ? await loadCommitments(user, { includeEnded: true, withPayoutsOf: id }) : [];
  await updateCashflow(user, id, { status });
  const row = before.find((item) => item.id === id);
  if (!row?.stoppedOn || !owedFromStart(row)) return { past: [] };
  const dates = await datesOf(user, id, today);
  return { past: passedWhileStopped(row, dates, today).length ? dates.filter((item) => item.status === "overdue" && item.dueDay < today) : [] };
}

/** One date changed by the user: skip it, move it, another amount this time; null clears the change. */
export async function setOverride(
  user: CoachUser,
  id: number,
  dueDay: string,
  change: { action: "skip" | "move" | "amount"; newDay?: string | null; amount?: number | null } | null,
): Promise<void> {
  await ownedRow(user, id);
  if (!isCalendarDay(dueDay)) throw bad("اليوم ده مش صحيح.");
  const where = and(eq(commitmentOverrides.userId, user.userId), eq(commitmentOverrides.userType, user.userType),
    eq(commitmentOverrides.cashflowId, id), eq(commitmentOverrides.dueDay, dueDay));
  if (!change) {
    await db.delete(commitmentOverrides).where(where);
    await remindAgain(db, user, id);
    await reopenPrice(db, user, id, dueDay);
    return;
  }
  if (change.action === "move" && (!change.newDay || !isCalendarDay(change.newDay))) throw bad("اختار اليوم الجديد.");
  if (change.action === "amount" && !(change.amount && change.amount > 0)) throw bad("اكتب المبلغ المرة دي.");
  const values = {
    action: change.action,
    newDay: change.action === "move" ? change.newDay! : null,
    amount: change.action === "amount" ? new Decimal(change.amount!).toFixed(2) : null,
  };
  await db.insert(commitmentOverrides).values({ userId: user.userId, userType: user.userType, cashflowId: id, dueDay, ...values })
    .onDuplicateKeyUpdate({ set: values });
  await remindAgain(db, user, id);
  // The amount the person gives the date stands over what closed it.
  if (change.action === "amount") await reopenPrice(db, user, id, dueDay);
}

/**
 * Replaces a schedule's dates (the school raised its fees from next term). A date with a payment keeps its day and its
 * amount, and may only be named again: a list that changes or drops it is refused. For the others the list is the last
 * word: an amount or a day given to one of them earlier (`setOverride`) goes, and only a skipped date stays skipped.
 */
export async function replaceScheduleItems(
  user: CoachUser,
  id: number,
  items: Array<{ dueDay: string; amount: number; label?: string | null }>,
): Promise<void> {
  if (!items.length || items.some((item) => !isCalendarDay(item.dueDay) || !(item.amount > 0))) throw bad("ضيف دفعة واحدة على الأقل بتاريخها ومبلغها.");
  const wanted = new Map(items.map((item) => [item.dueDay, item]));
  if (wanted.size !== items.length) throw bad("كل دفعة ليها يوم مختلف.");
  await db.transaction(async (tx) => {
    // A payment of one of the dates takes the same lock (`settleInTx`).
    const [row] = await tx.select().from(scheduledCashflows).where(and(own(user), eq(scheduledCashflows.id, id))).limit(1).for("update");
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الالتزام ده مش موجود." });
    if (row.shape !== "schedule") throw bad("الالتزام ده مش جدول دفعات.");
    const paidDays = new Set((await settlementsOf(user, [id], tx)).map((item) => item.dueDay));
    const where = and(eq(commitmentScheduleItems.userId, user.userId), eq(commitmentScheduleItems.userType, user.userType), eq(commitmentScheduleItems.cashflowId, id));
    const existing = await tx.select().from(commitmentScheduleItems).where(where);
    for (const item of existing) {
      if (!paidDays.has(item.dueDay)) continue;
      const next = wanted.get(item.dueDay);
      if (!next || !new Decimal(next.amount).eq(item.amount ?? next.amount)) {
        throw new TRPCError({ code: "CONFLICT", message: "فيه دفعة مدفوعة ميعادها أو مبلغها اتغيّر. فكّ ربط سدادها الأول." });
      }
    }
    const changes = await tx.select().from(commitmentOverrides).where(and(
      eq(commitmentOverrides.userId, user.userId), eq(commitmentOverrides.userType, user.userType), eq(commitmentOverrides.cashflowId, id),
    ));
    const gone = changes.filter((change) => !paidDays.has(change.dueDay) && (change.action !== "skip" || !wanted.has(change.dueDay)));
    if (gone.length) await tx.delete(commitmentOverrides).where(inArray(commitmentOverrides.id, gone.map((change) => change.id)));
    // A moved date is now a date of its own: what the person said about it goes with it.
    const answered = await tx.select({ dueDay: commitmentQuestions.dueDay }).from(commitmentQuestions).where(and(
      eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType), eq(commitmentQuestions.cashflowId, id),
      eq(commitmentQuestions.kind, "due_check"), inArray(commitmentQuestions.answer, ["not_yet", "not_yet_final"]),
    ));
    for (const change of gone) {
      if (change.action !== "move" || !change.newDay || wanted.has(change.dueDay) || !wanted.has(change.newDay)) continue;
      if (answered.some((question) => question.dueDay === change.dueDay)) await knownUnpaid(tx, user, { cashflowId: id, dueDay: change.newDay });
    }
    await tx.delete(commitmentScheduleItems).where(where);
    await tx.insert(commitmentScheduleItems).values(items.map((item) => ({
      userId: user.userId, userType: user.userType, cashflowId: id, dueDay: item.dueDay,
      amount: new Decimal(item.amount).toFixed(2), label: item.label?.trim() || null,
    })));
    await remindAgain(tx, user, id);
  });
  await invalidateFinanceUserCache(user.userId, user.userType).catch(() => undefined);
}

/** The commitment's dates changed: the reminder job works out again when to look at it. */
async function remindAgain(tx: Pick<typeof db, "update">, user: CoachUser, id: number): Promise<void> {
  await tx.update(scheduledCashflows).set(REMIND_AGAIN).where(and(own(user), eq(scheduledCashflows.id, id)));
}

export { updateCashflow as updateCommitment };

// ─── Reading: rows with names, progress and occurrences ───

export interface CommitmentRow extends ScheduleRow {
  provider: string | null;
  catalogSlug: string | null;
  beneficiaryContactId: number | null;
  beneficiaryName: string | null;
  paymentMethod: string | null;
  gam3eyaTurn: number | null;
  category: string | null;
  subCategory: string | null;
  remindDaysBefore: number | null;
  remindHour: number | null;
  remindersEnabled: boolean;
  createdDay: string;
  /** A debt: the loan entry it began with, and how much of it the ledger held when it was added. */
  originExpenseId?: number | null;
  openingRecorded?: number;
}

export async function loadCommitments(user: CoachUser, options: { ids?: number[]; includeEnded?: boolean; withPayoutsOf?: number } = {}, reader: Pick<typeof db, "select"> = db): Promise<CommitmentRow[]> {
  const statuses = options.includeEnded ? ["active", "paused", "ended"] : ["active", "paused"];
  const rows = await reader.select().from(scheduledCashflows).where(and(
    own(user), inArray(scheduledCashflows.status, statuses),
    ...(options.ids?.length ? [inArray(scheduledCashflows.id, options.ids)] : []),
    ...(options.withPayoutsOf ? [or(eq(scheduledCashflows.id, options.withPayoutsOf), eq(scheduledCashflows.parentId, options.withPayoutsOf))] : []),
  )).orderBy(desc(scheduledCashflows.createdAt)).limit(300);
  const contactIds = [...new Set(rows.flatMap((row) => [row.contactId, row.beneficiaryContactId]).filter((id): id is number => !!id))];
  const contacts = contactIds.length ? await reader.select({ id: userContacts.id, name: userContacts.name }).from(userContacts).where(and(
    eq(userContacts.userId, user.userId), eq(userContacts.userType, user.userType), inArray(userContacts.id, contactIds),
  )) : [];
  const nameOf = new Map(contacts.map((contact) => [contact.id, contact.name]));
  const detailed = await withScheduleDetails(user, rows.map((row) => toScheduleRow(row, row.contactId ? nameOf.get(row.contactId) ?? null : null)), reader);
  return detailed.map((schedule, index) => toCommitmentRow(rows[index], schedule,
    rows[index].beneficiaryContactId ? nameOf.get(rows[index].beneficiaryContactId!) ?? null : null));
}

/** A commitment as the app and the reminders read it: its schedule with the stored fields beside it. */
export function toCommitmentRow(row: typeof scheduledCashflows.$inferSelect, schedule: ScheduleRow, beneficiaryName: string | null = null): CommitmentRow {
  return {
    ...schedule,
    provider: row.provider,
    catalogSlug: row.catalogSlug,
    beneficiaryContactId: row.beneficiaryContactId,
    beneficiaryName,
    paymentMethod: row.paymentMethod,
    gam3eyaTurn: row.gam3eyaTurn,
    category: row.category,
    subCategory: row.subCategory,
    remindDaysBefore: row.remindDaysBefore,
    remindHour: row.remindHour,
    remindersEnabled: row.remindersEnabled,
    createdDay: businessDateKey(row.createdAt),
    originExpenseId: row.originExpenseId,
    openingRecorded: Number(row.openingRecorded),
  };
}

/** What was paid toward each date of these commitments: only what a date is worked out from, since old ones have many. */
async function settlementsOf(user: CoachUser, ids: number[], reader: Pick<typeof db, "select"> = db) {
  if (!ids.length) return [];
  return reader.select({
    id: cashflowSettlements.id, clientRequestId: cashflowSettlements.clientRequestId,
    cashflowId: cashflowSettlements.cashflowId, dueDay: cashflowSettlements.dueDay, amount: cashflowSettlements.amount,
    expenseId: cashflowSettlements.expenseId, closesDue: cashflowSettlements.closesDue,
  }).from(cashflowSettlements).where(settlementsIn(user, ids));
}

const settlementsIn = (user: CoachUser, ids: number[]) =>
  and(eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), inArray(cashflowSettlements.cashflowId, ids));

export interface Progress {
  /** Installments: paid of total. */
  paidCount: number | null;
  totalCount: number | null;
  /** Money still to pay (or to receive) on every remaining date; null when an amount is unknown. */
  remainingAmount: number | null;
  paidAmount: number;
  next: Occurrence | null;
  lastDay: string | null;
  overdue: number;
}

/** Where a commitment stands. `list` holds every date of it (`wholeSchedule`), never a window. */
export function progressOf(row: CommitmentRow, list: Occurrence[], today: string): Progress {
  const mine = list.filter((item) => item.cashflowId === row.id && item.status !== "skipped");
  const finite = hasEnd(row);
  const sum = (values: Array<number | null>) => values.reduce<Decimal>((total, value) => total.plus(value ?? 0), new Decimal(0));
  const paidAmount = sum(mine.map((item) => item.paid));
  const open = mine.filter((item) => item.status !== "paid" && item.status !== "unconfirmed");
  // What is left of a debt is the debt less what was paid of it, however its dates split it.
  const debt = row.shape === "balance" && row.totalAmount != null ? Decimal.max(0, new Decimal(row.totalAmount).minus(paidAmount)) : null;
  const known = finite && !open.some((item) => item.remaining == null);
  const remainingAmount = debt ? debt.toNumber() : known ? sum(open.map((item) => item.remaining)).toNumber() : null;
  const counted = row.shape === "fixed" || row.shape === "gam3eya" || row.shape === "schedule" || (row.shape === "balance" && row.occurrenceCount != null);
  const before = row.shape === "fixed" || row.shape === "balance" ? Math.max(0, row.paidBeforeCount ?? 0) : 0;
  const paidCount = counted ? before + mine.filter((item) => item.status === "paid").length : null;
  const totalCount = row.shape === "schedule" ? new Set((row.items ?? []).map((item) => item.dueDay)).size : counted ? row.occurrenceCount ?? null : null;
  const dayOf = (item: Occurrence) => item.effectiveDay ?? item.dueDay;
  const next = [...open].sort((a, b) => dayOf(a).localeCompare(dayOf(b)))[0] ?? null;
  const lastDay = finite ? mine.map(dayOf).sort().at(-1) ?? null : null;
  return {
    paidCount, totalCount, remainingAmount, paidAmount: paidAmount.toNumber(), next, lastDay,
    overdue: open.filter((item) => item.status === "overdue" && dayOf(item) < today).length,
  };
}

/** Every date of each commitment, by its id; one without an end as far ahead as the caller shows (`wholeSchedule`). */
function schedulesOf(rows: CommitmentRow[], settled: Awaited<ReturnType<typeof settlementsOf>>, today: string, aheadDays?: number): Map<number, Occurrence[]> {
  const paid = new Map<number, typeof settled>(rows.map((row) => [row.id, []]));
  for (const item of settled) paid.get(item.cashflowId)?.push(item);
  return new Map(rows.map((row) => [row.id, wholeSchedule(row, paid.get(row.id)!, today, aheadDays)]));
}

/** What was paid toward the dates `occurrences` finds between two days: their own days, moved dates, and historical installments of counted rows. */
function settlementsBetween(user: CoachUser, rows: CommitmentRow[], from: string, to: string) {
  return listSettlementsForSchedules(user, rows, from, to);
}

/** How far ahead the list of commitments shows dates. */
const OVERVIEW_DAYS = 60;

/** Everything a list or the hub needs at once: each commitment with its progress, and the open dates. */
export async function commitmentsOverview(user: CoachUser) {
  await migrateInstallmentPlans(user).catch((err) => log.warn({ err, event: "commitments.installment_migration_failed", userId: user.userId }, "Installment plans were not migrated"));
  const today = businessDateKey();
  const rows = await loadCommitments(user, { includeEnded: true });
  const settled = await settlementsOf(user, rows.map((row) => row.id));
  const dates = schedulesOf(rows, settled, today, OVERVIEW_DAYS);
  // Paused and ended commitments keep their progress and history; nothing of theirs is due.
  const all = rows.filter((row) => row.status === "active").flatMap((row) => dates.get(row.id)!);
  const catalog = await catalogFor(rows.map((row) => row.catalogSlug));
  const items = rows.filter((row) => !row.parentId).map((row) => {
    const payouts = rows.filter((child) => child.parentId === row.id).sort((a, b) => (a.startDay ?? "").localeCompare(b.startDay ?? ""));
    const statusOf = (child: CommitmentRow) => dates.get(child.id)?.[0]?.status ?? null;
    // The payout shown first: the next one not yet received, else the last.
    const payout = payouts.find((child) => statusOf(child) !== "paid") ?? payouts.at(-1) ?? null;
    return {
      ...publicRow(row, catalog),
      progress: progressOf(row, dates.get(row.id)!, today),
      payout: payout ? { id: payout.id, dueDay: payout.startDay, amount: payout.amount == null ? null : Number(payout.amount), status: statusOf(payout) } : null,
      payouts: payouts.map((child) => ({ id: child.id, dueDay: child.startDay, amount: child.amount == null ? null : Number(child.amount), status: statusOf(child) })),
    };
  });
  const monthEnd = addDays(today, OVERVIEW_DAYS);
  const lately = addDays(today, -45);
  const due = all
    .filter((item) => item.status !== "paid" || (item.effectiveDay ?? item.dueDay) >= lately)
    .filter((item) => (item.effectiveDay ?? item.dueDay) <= monthEnd && (item.status !== "unconfirmed" || item.dueDay >= lately))
    .filter((item) => !(item.undated && item.status === "paid"));
  const profile = await getSmartProfile(user.userId, user.userType).catch(() => null);
  const hasFixedSalary = profile?.financialInfo?.hasFixedSalary !== false;
  const salaryDay = hasFixedSalary ? Number(profile?.financialInfo?.salaryDay) || 0 : 0;
  const [todayYear, todayMonth, todayDayNum] = today.split("-").map(Number);
  const daysInMonth = new Date(Date.UTC(todayYear, todayMonth, 0)).getUTCDate();
  const effectiveSalaryDay = salaryDay > 1 ? Math.min(salaryDay, daysInMonth) : 1;
  const cycleMonth =
    salaryDay > 1 && todayDayNum < effectiveSalaryDay
      ? shiftMonthKey(today.slice(0, 7), -1)
      : today.slice(0, 7);
  const { startDay: cycleStart, endDay: cycleEnd } = getFinancialMonthDayRange(
    cycleMonth,
    salaryDay > 1 ? salaryDay : null,
  );
  const inMonth = all.filter((item) => {
    const day = item.effectiveDay ?? item.dueDay;
    return day >= cycleStart && day <= cycleEnd && item.direction === "out" && item.status !== "skipped" && item.status !== "unconfirmed";
  });
  const sum = (values: Array<number | null>) => values.reduce<Decimal>((total, value) => total.plus(value ?? 0), new Decimal(0)).toNumber();
  return {
    today,
    items,
    due,
    summary: {
      dueThisMonth: sum(inMonth.map((item) => item.amount)),
      paidThisMonth: sum(inMonth.map((item) => item.paid)),
      leftThisMonth: sum(inMonth.map((item) => item.remaining)),
      overdue: all.filter((item) => item.status === "overdue").length,
      installmentsLeft: sum(items.filter((item) => item.status !== "ended" && ["installment", "loan", "property"].includes(item.kind)).map((item) => item.progress.remainingAmount)),
    },
  };
}

/** One commitment with every date from its start to its end (or a year ahead), and each payment linked to it. */
export async function commitmentDetail(user: CoachUser, id: number) {
  const today = businessDateKey();
  const rows = await loadCommitments(user, { includeEnded: true, withPayoutsOf: id });
  const row = rows.find((item) => item.id === id);
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الالتزام ده مش موجود." });
  const settled = await db.select().from(cashflowSettlements).where(settlementsIn(user, rows.map((item) => item.id)));
  const all = [...schedulesOf(rows, settled, today).values()].flat();
  const ahead = addDays(today, 366);
  const dates = hasEnd(row) ? all : all.filter((item) => item.cashflowId !== id || (item.effectiveDay ?? item.dueDay) <= ahead);
  dates.sort((a, b) => (a.effectiveDay ?? a.dueDay).localeCompare(b.effectiveDay ?? b.dueDay) || a.cashflowId - b.cashflowId);
  const expenseIds = settled.map((item) => item.expenseId).filter((value): value is number => !!value);
  const payments = expenseIds.length ? await db.select({
    id: expenses.id, amount: expenses.amount, date: expenses.date, description: expenses.description, source: expenses.source, category: expenses.category,
  }).from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType), inArray(expenses.id, expenseIds))) : [];
  const catalog = await catalogFor([row.catalogSlug]);
  return {
    today,
    commitment: { ...publicRow(row, catalog), progress: progressOf(row, all, today), filing: filingOf(row) },
    dates: dates.map((item) => ({
      ...item,
      settlements: settled.filter((settlement) => settlement.cashflowId === item.cashflowId && settlement.dueDay === item.dueDay).map((settlement) => {
        const payment = payments.find((expense) => expense.id === settlement.expenseId);
        return {
          id: settlement.id, amount: Number(settlement.amount), source: settlement.source, matchedBy: settlement.matchedBy, linkedAt: settlement.createdAt,
          expense: payment ? { id: payment.id, amount: Math.abs(Number(payment.amount)), date: payment.date, description: payment.description, source: payment.source } : null,
        };
      }),
    })),
  };
}

type Catalog = Map<string, { slug: string; name: string; nameAr: string; brandColor: string | null; logoUrl: string | null; matchTokens: string[]; aliases: string[] }>;

async function catalogFor(slugs: Array<string | null>): Promise<Catalog> {
  const wanted = [...new Set(slugs.filter((slug): slug is string => !!slug))];
  if (!wanted.length) return new Map();
  const rows = await db.select().from(subscriptionCatalog).where(inArray(subscriptionCatalog.slug, wanted));
  return new Map(rows.map((row) => [row.slug, {
    slug: row.slug, name: row.name, nameAr: row.nameAr, brandColor: row.brandColor ?? null, logoUrl: logoOf(row),
    matchTokens: Array.isArray(row.matchTokens) ? (row.matchTokens as string[]) : [],
    aliases: aliasesOf(row.aliases),
  }]));
}

/**
 * What a user can pick, with names, colours and logos (the admin edits them): the subscriptions by default, or the
 * companies of the given kinds (phone and internet lines, installment companies, clubs, insurers; decision 0066).
 */
export async function subscriptionChoices(kinds: readonly string[] = ["service"]) {
  const rows = await db.select().from(subscriptionCatalog).where(and(eq(subscriptionCatalog.status, "active"), inArray(subscriptionCatalog.kind, [...kinds])));
  // The seed lists the services most people in Egypt pay for first; admin additions follow.
  return rows.sort((a, b) => a.id - b.id)
    .map((row) => ({ slug: row.slug, name: row.name, nameAr: row.nameAr, cycle: row.cycle, group: row.subCategoryId, kind: row.kind,
      brandColor: row.brandColor ?? null, logoUrl: logoOf(row), aliases: aliasesOf(row.aliases) }));
}

/** The other names of a catalog row (decision 0074): the phone's search finds it by these too. */
function aliasesOf(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((alias): alias is string => typeof alias === "string") : [];
}

function publicRow(row: CommitmentRow, catalog: Catalog) {
  const brand = row.catalogSlug ? catalog.get(row.catalogSlug) ?? null : null;
  return {
    id: row.id, kind: row.kind, shape: row.shape ?? "recurring", direction: row.direction, title: row.title,
    amount: row.amount == null ? null : Number(row.amount), amountVaries: !!row.amountVaries, estimatedAmount: row.estimatedAmount ?? null,
    recurrence: row.recurrence, intervalCount: row.intervalCount ?? 1, startDay: row.startDay, endDay: row.endDay,
    occurrenceCount: row.occurrenceCount ?? null, paidBeforeCount: row.paidBeforeCount ?? 0,
    totalAmount: row.totalAmount == null ? null : Number(row.totalAmount),
    provider: row.provider, contactId: row.contactId ?? null, contactName: row.contactName ?? null,
    beneficiaryContactId: row.beneficiaryContactId, beneficiaryName: row.beneficiaryName,
    paymentMethod: row.paymentMethod, gam3eyaTurn: row.gam3eyaTurn, status: row.status, items: row.items ?? [],
    remindDaysBefore: row.remindDaysBefore, remindHour: row.remindHour, remindersEnabled: row.remindersEnabled,
    catalog: brand ? { slug: brand.slug, name: brand.name, nameAr: brand.nameAr, brandColor: brand.brandColor, logoUrl: brand.logoUrl } : null,
    /** What to say when recording a payment of it: "دفعت قسط مدرسة محمد". */
    sayHint: sayHintOf(row.kind, row.title),
  };
}

/** The open and paid dates of one month, for the calendar (logos on days, the day's sheet). */
export async function commitmentsMonth(user: CoachUser, month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw bad("الشهر بالشكل 2026-11.");
  const today = businessDateKey();
  const rows = await loadCommitments(user);
  const from = `${month}-01`;
  const to = addDays(addDays(`${month}-28`, 4).slice(0, 7) + "-01", -1);
  const settled = await settlementsOf(user, rows.map((row) => row.id));
  const catalog = await catalogFor(rows.map((row) => row.catalogSlug));
  const list = occurrences(rows, settled, from, to, today).filter((item) => item.status !== "skipped");
  return list.map((item) => {
    const row = rows.find((candidate) => candidate.id === item.cashflowId)!;
    const brand = row.catalogSlug ? catalog.get(row.catalogSlug) : undefined;
    return { ...item, day: item.effectiveDay ?? item.dueDay, catalogSlug: row.catalogSlug, brandColor: brand?.brandColor ?? null, logoUrl: brand?.logoUrl ?? null };
  });
}

// ─── Paying, linking and learning ───

export interface PaymentInput {
  cashflowId: number;
  dueDay: string;
  amount?: number | null;
  /** False: it was paid off the records, someone else paid it. */
  record?: boolean;
  walletId?: number | null;
  clientRequestId?: string | null;
  /** The day it was paid; today when absent. */
  date?: string | null;
  /** The person saw that this is more than the date owes and said it is right. */
  acceptMore?: boolean;
}

/**
 * "دفعته": records the payment in the ledger on the day and account the person gave, filed where the commitment says,
 * and links it to the date in one transaction, so a payment the date refuses (already paid, more than it owes) leaves
 * nothing in the ledger; or, with `record` false, says it was paid off the records. An amount nobody stated is never
 * filed: a varying bill needs what it came to. A `clientRequestId` makes it safe to send again: a retry after a lost
 * answer returns the payment the first try recorded.
 */
export async function payDue(user: CoachUser, input: PaymentInput): Promise<{ expenseId: number | null; settlementId: number }> {
  const row = await ownedRow(user, input.cashflowId);
  if (row.status === "ended") {
    throw new TRPCError({ code: "CONFLICT", message: "الالتزام ده منتهي. رجّعه شغّال الأول عشان تسجّل عليه سداد." });
  }
  const owner = { userId: user.userId, userType: user.userType };
  const key = input.clientRequestId?.trim() || null;
  if (key && input.record !== false) {
    const [made] = await ledgerEntriesByRequestId(owner, [key]);
    if (made) return paidBy(user, row.id, input.dueDay, made.id);
  }
  const [schedule] = await loadCommitments(user, { ids: [row.id], includeEnded: true });
  const settled = await settlementsOf(user, [row.id]);
  const today = businessDateKey();
  const occurrence = occurrenceOn(schedule, settled, input.dueDay, today);
  if (!occurrence) throw bad("اليوم ده مش من مواعيد الالتزام ده.");
  if (input.record === false) {
    const declared = settled.find((item) => item.expenseId === null && (key ? item.clientRequestId === key : item.dueDay === input.dueDay));
    if (declared) return { expenseId: null, settlementId: declared.id };
  }
  const amount = input.amount && input.amount > 0 ? input.amount : occurrence.estimated ? null : occurrence.remaining;
  if (!amount || amount <= 0) throw bad("اكتب دفعت كام.");
  if (input.date && (!isCalendarDay(input.date) || input.date > today)) throw bad("اختار يوم الدفع: النهارده أو يوم فات.");
  const parts = partsOf(schedule, settled, input.dueDay, amount, input.acceptMore === true, today);
  if (input.record === false) {
    const result = await db.transaction((tx) => settleParts(tx, user, row.id, parts, { expenseId: null, matchedBy: "user", acceptMore: input.acceptMore, clientRequestId: key }));
    await invalidateFinanceUserCache(user.userId, user.userType).catch(() => undefined);
    return { expenseId: null, settlementId: result.id };
  }
  const filing = filingOf(row);
  const direction = row.direction === "in" ? "incoming" as const : "outgoing" as const;
  const when = input.date && input.date !== today ? new Date(`${input.date}T12:00:00Z`) : new Date();
  const label = occurrence.number && occurrence.total ? ` · ${occurrence.number} من ${occurrence.total}` : "";
  let paid: { expenseId: number; settlementId: number };
  try {
    paid = await db.transaction(async (tx) => {
      const [expenseId] = await insertLedgerEntriesInTx(tx, owner, [{
        type: filing.type, amount, direction: filing.type === "transfer" ? direction : undefined, movementKind: filing.movementKind,
        category: filing.category, subCategory: filing.subCategory, description: `${row.title}${label}`, source: "manual", date: when,
        contactId: row.contactId ?? null, walletId: input.walletId ?? null, clientRequestId: key,
        // How the commitment is paid, unless the person named the account this time: a card's or an automatic debit's
        // payment never comes out of their hand cash.
        paymentMethod: input.walletId ? null : row.paymentMethod,
      }]);
      if (!expenseId) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "ماقدرناش نسجل الدفعة. جرّب تاني." });
      await bumpStreakInTx(tx, owner);
      const settlement = await settleParts(tx, user, row.id, parts, { expenseId, matchedBy: "user", acceptMore: input.acceptMore });
      return { expenseId, settlementId: settlement.id };
    });
  } catch (err) {
    // Two tries of one payment at the same moment: the second meets the key's unique index and returns the first.
    if (key && isDuplicateEntryError(err)) {
      const [made] = await ledgerEntriesByRequestId(owner, [key]);
      if (made) return paidBy(user, row.id, input.dueDay, made.id);
    }
    throw err;
  }
  await afterLedgerWrite(owner, { spending: filing.type === "expense" });
  return paid;
}

/**
 * How an amount goes over a commitment's dates. All of it to its own date, except on a debt: there the part above the
 * date pays the next installments, then any earlier one still open, and what is above the whole debt is on no date (the
 * person's balance shows it). Without `more` the date takes only what it owes, and refuses the rest.
 */
function partsOf(row: ScheduleRow, settled: SettlementRow[], dueDay: string, amount: number, more: boolean, today: string): Array<{ dueDay: string; amount: number }> {
  if (row.shape !== "balance" || !more) return [{ dueDay, amount }];
  const open = wholeSchedule(row, settled, today).filter((item) => (item.remaining ?? 0) > 0);
  const ordered = [...open.filter((item) => item.dueDay >= dueDay), ...open.filter((item) => item.dueDay < dueDay).reverse()];
  const parts: Array<{ dueDay: string; amount: number }> = [];
  let left = new Decimal(amount);
  for (const item of ordered) {
    if (left.lte(0)) break;
    const part = Decimal.min(left, item.remaining!);
    parts.push({ dueDay: item.dueDay, amount: part.toNumber() });
    left = left.minus(part);
  }
  return parts.length ? parts : [{ dueDay, amount }];
}

/** Settles each part of one payment; returns the first, the date the person paid. */
async function settleParts(tx: CashflowTx, user: CoachUser, cashflowId: number, parts: Array<{ dueDay: string; amount: number }>,
  how: { expenseId: number | null; matchedBy: "user" | "question" | "auto"; acceptMore?: boolean; clientRequestId?: string | null }) {
  const made: Array<{ id: number; amount: number }> = [];
  for (const [index, part] of parts.entries()) {
    const clientRequestId = how.clientRequestId ? (index ? `${how.clientRequestId.slice(0, 60)}:${index}` : how.clientRequestId) : null;
    made.push(await settleInTx(tx, user, { ...part, ...how, clientRequestId, cashflowId }));
  }
  return made[0];
}

/** The answer to a payment sent again: the date it paid, linked again if that link was undone meanwhile. */
async function paidBy(user: CoachUser, cashflowId: number, dueDay: string, expenseId: number): Promise<{ expenseId: number; settlementId: number }> {
  const [link] = await db.select({ id: cashflowSettlements.id }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
    eq(cashflowSettlements.cashflowId, cashflowId), eq(cashflowSettlements.dueDay, dueDay), eq(cashflowSettlements.expenseId, expenseId),
  )).limit(1);
  if (link) return { expenseId, settlementId: link.id };
  const result = await settle(user, { cashflowId, dueDay, expenseId, amount: null, matchedBy: "user" });
  return { expenseId, settlementId: result.id };
}

type LinkInput = { expenseId: number; cashflowId: number; dueDay: string; amount?: number | null; matchedBy?: "user" | "question" | "auto" };

/**
 * Links an already recorded payment to a date and learns how the user names it. A link sent again after a lost answer
 * returns the one the first try made.
 */
export async function linkExpense(user: CoachUser, input: LinkInput): Promise<{ id: number; amount: number }> {
  const made = await linkMade(user, input);
  if (made) return made;
  try {
    return await linkOnce(user, input);
  } catch (err) {
    // Two tries at the same moment: the second finds the date paid by the first.
    const first = await linkMade(user, input);
    if (first) return first;
    throw err;
  }
}

async function linkMade(user: CoachUser, input: LinkInput): Promise<{ id: number; amount: number } | null> {
  const [link] = await db.select({ id: cashflowSettlements.id, amount: cashflowSettlements.amount }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
    eq(cashflowSettlements.cashflowId, input.cashflowId), eq(cashflowSettlements.dueDay, input.dueDay), eq(cashflowSettlements.expenseId, input.expenseId),
  )).limit(1);
  return link ? { id: link.id, amount: Number(link.amount) } : null;
}

async function linkOnce(user: CoachUser, input: LinkInput) {
  const matchedBy = input.matchedBy ?? "user";
  const [row] = await loadCommitments(user, { ids: [input.cashflowId], includeEnded: true });
  const [payment] = row?.shape === "balance" && input.amount == null
    ? await db.select({ amount: expenses.amount }).from(expenses).where(and(eq(expenses.id, input.expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType))).limit(1)
    : [];
  // A repayment larger than one installment pays the next ones too.
  const parts = payment ? partsOf(row, await settlementsOf(user, [row.id]), input.dueDay, Math.abs(Number(payment.amount)), true, businessDateKey()) : [];
  const result = parts.length > 1
    ? await db.transaction((tx) => settleParts(tx, user, row.id, parts, { expenseId: input.expenseId, matchedBy }))
    : await settle(user, { cashflowId: input.cashflowId, dueDay: input.dueDay, expenseId: input.expenseId, amount: input.amount ?? null, matchedBy });
  await afterLink(user, input.cashflowId, input.expenseId).catch((err) => log.warn({ err, event: "commitments.learn_failed", userId: user.userId }, "Learning from a link failed"));
  return result;
}

/** The recorded payments that could be a date's, for "was it one of these?" before anything is recorded again. */
export async function paymentsFor(user: CoachUser, input: { cashflowId: number; dueDay: string }) {
  const [row] = await loadCommitments(user, { ids: [input.cashflowId] });
  if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "الالتزام ده مش موجود." });
  const occurrence = occurrenceOn(row, await settlementsOf(user, [row.id]), input.dueDay, businessDateKey());
  if (!occurrence || occurrence.status === "paid") return [];
  return suggestPayments(user, occurrence, filingOf(row));
}

/** After a link: the payment is filed where its commitment files payments, and its words are remembered. */
async function afterLink(user: CoachUser, cashflowId: number, expenseId: number) {
  const [row] = await db.select().from(scheduledCashflows).where(and(own(user), eq(scheduledCashflows.id, cashflowId))).limit(1);
  const [payment] = await db.select().from(expenses).where(and(eq(expenses.id, expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType))).limit(1);
  if (!row || !payment) return;
  const filing = filingOf(row);
  // An entry of the business keeps the business's own category.
  if (filing.type === "expense" && payment.type === "expense" && payment.businessId === null && (payment.category !== filing.category || payment.subCategory !== filing.subCategory)) {
    await updateLedgerEntry({ userId: user.userId, userType: user.userType }, expenseId, { category: filing.category, subCategory: filing.subCategory }, { internal: true });
  }
  const phrase = learnedPhrase(`${payment.description ?? ""} ${payment.rawText ?? ""}`);
  if (phrase) await adjustHint(user, cashflowId, "phrase", phrase, 1);
  const sender = senderOf(payment.parsedMetadata);
  if (sender) await adjustHint(user, cashflowId, "sender", sender, 1);
}

async function adjustHint(user: CoachUser, cashflowId: number, kind: "phrase" | "sender", value: string, delta: number) {
  await db.insert(commitmentHints).values({ userId: user.userId, userType: user.userType, cashflowId, kind, value, weight: Math.max(delta, 0) || -1 })
    .onDuplicateKeyUpdate({ set: { weight: sqlAdd(delta), lastSeenAt: new Date() } });
}

const sqlAdd = (delta: number) => sql`${commitmentHints.weight} + ${delta}`;

/** The bank or wallet a captured row came from, as the capture stored it; null for typed and spoken rows. */
function senderOf(metadata: unknown): string | null {
  const capture = metadata && typeof metadata === "object" ? (metadata as { capture?: { source?: unknown; sourceSlug?: unknown } }).capture : undefined;
  const value = capture?.sourceSlug ?? capture?.source;
  return typeof value === "string" && value.trim() ? value.trim().toLowerCase().slice(0, 60) : null;
}

/** Unlinks a payment; a link the user undoes teaches that the payment's words do not name this commitment. */
export async function unlinkSettlement(user: CoachUser, settlementId: number): Promise<void> {
  const [settlement] = await db.select().from(cashflowSettlements).where(and(
    eq(cashflowSettlements.id, settlementId), eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType),
  )).limit(1);
  if (!settlement) return;
  await unsettle(user, settlementId);
  if (settlement.expenseId && (settlement.matchedBy === "auto" || settlement.matchedBy === "question")) {
    const [payment] = await db.select().from(expenses).where(and(eq(expenses.id, settlement.expenseId), eq(expenses.userId, user.userId), eq(expenses.userType, user.userType))).limit(1);
    const phrase = payment ? learnedPhrase(`${payment.description ?? ""} ${payment.rawText ?? ""}`) : null;
    if (phrase) await adjustHint(user, settlement.cashflowId, "phrase", phrase, -2);
  }
}

// ─── Matching saved payments ───

export interface CommitmentLinkResult {
  expenseId: number;
  status: "linked" | "ask" | "none";
  cashflowId?: number;
  title?: string;
  dueDays?: string[];
  number?: number | null;
  total?: number | null;
  /** What is left of the commitment after this payment; null when unknown. */
  remainingAmount?: number | null;
  settlementIds?: number[];
  questionId?: number;
  /** The key to answer the question with (`commitments.answer`). */
  questionKey?: string;
  candidates?: Array<{ cashflowId: number; title: string; dueDay: string; amount: number | null }>;
  /**
   * A subscription or bill linked at a price that moved by at most 15%: what it was and what was paid. That date took
   * the new amount; the app offers to make it the commitment's price from now on (`commitments.update`).
   */
  priceChange?: { from: number; to: number };
}

/**
 * What the matcher did with payments the user just saved: the commitment each paid (with the installment's number and
 * what is left) and the settlements to undo it, or the open question to ask. The app reads it after a save, so the
 * offline outbox needs no change.
 */
export async function linksForExpenses(user: CoachUser, expenseIds: number[]): Promise<CommitmentLinkResult[]> {
  if (!expenseIds.length) return [];
  const settled = await db.select().from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), inArray(cashflowSettlements.expenseId, expenseIds),
  ));
  const questions = await db.select().from(commitmentQuestions).where(and(
    eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType), eq(commitmentQuestions.status, "open"),
    inArray(commitmentQuestions.dedupeKey, expenseIds.map((id) => `link:${id}`)),
  ));
  const rows = await loadCommitments(user, { ids: [...new Set(settled.map((item) => item.cashflowId))], includeEnded: true });
  const allSettled = await settlementsOf(user, rows.map((row) => row.id));
  const today = businessDateKey();
  return expenseIds.map((expenseId) => {
    const own = settled.filter((item) => item.expenseId === expenseId);
    if (own.length) {
      const row = rows.find((item) => item.id === own[0].cashflowId);
      if (row) {
        const list = wholeSchedule(row, allSettled.filter((item) => item.cashflowId === row.id), today);
        const last = list.find((item) => item.dueDay === own.at(-1)!.dueDay);
        return {
          expenseId, status: "linked" as const, cashflowId: row.id, title: row.title, dueDays: own.map((item) => item.dueDay),
          number: last?.number ?? null, total: last?.total ?? null,
          remainingAmount: progressOf(row, list, today).remainingAmount, settlementIds: own.map((item) => item.id),
        };
      }
    }
    const question = questions.find((item) => item.dedupeKey === `link:${expenseId}`);
    if (question) {
      return {
        expenseId, status: "ask" as const, questionId: question.id, questionKey: question.dedupeKey,
        candidates: (question.candidates as Array<{ cashflowId: number; title: string; dueDay: string; amount: number | null }>) ?? [],
      };
    }
    return { expenseId, status: "none" as const };
  });
}

/**
 * Runs the strict matcher over rows the user just saved: links what is certain (and says so, with the settlement ids
 * to undo), stores a question for what is likely, and stays silent otherwise. Never throws: a failure only means no
 * link, and the save stands.
 */
export async function matchSavedExpenses(user: CoachUser, expenseIds: number[]): Promise<CommitmentLinkResult[]> {
  if (!expenseIds.length) return [];
  const queued = and(eq(ledgerCommitmentJobs.userId, user.userId), eq(ledgerCommitmentJobs.userType, user.userType),
    inArray(ledgerCommitmentJobs.expenseId, expenseIds));
  try {
    const results = await matchPayments(user, expenseIds);
    await db.delete(ledgerCommitmentJobs).where(queued);
    return results;
  } catch (err) {
    log.warn({ err, event: "commitments.match_failed", userId: user.userId }, "Matching saved payments failed");
    await db.update(ledgerCommitmentJobs).set({ nextAttemptAt: new Date(Date.now() + 120_000) }).where(queued).catch(() => undefined);
    return expenseIds.map(expenseId => ({ expenseId, status: "none" as const }));
  }
}

async function matchPayments(user: CoachUser, expenseIds: number[]): Promise<CommitmentLinkResult[]> {
  const settings = await getSystemSettings();
  const autoLink = settings.commitments_auto_link_enabled !== "false";
  const payments = await db.select().from(expenses).where(and(
    eq(expenses.userId, user.userId), eq(expenses.userType, user.userType), inArray(expenses.id, expenseIds),
  ));
  const rows = await loadCommitments(user);
  const active = rows.filter((row) => row.status === "active");
  if (!payments.length || !active.length) return payments.map((payment) => ({ expenseId: payment.id, status: "none" as const }));
  const settled = await settlementsOf(user, active.map((row) => row.id));
  const hints = await db.select().from(commitmentHints).where(and(eq(commitmentHints.userId, user.userId), eq(commitmentHints.userType, user.userType)));
  const catalog = await catalogFor(active.map((row) => row.catalogSlug));
  // A payment's reading may name its commitment. Read only the owner's log rows.
  const readings = await loadReadingLogItems(user, payments.map((payment) => payment.classificationLogId));
  const results: CommitmentLinkResult[] = [];
  const dates = schedulesOf(active, settled, businessDateKey());
  for (const payment of payments) {
    if (await recordsOpening(user, active, payment)) {
      results.push({ expenseId: payment.id, status: "none" });
      continue;
    }
    if (settled.some((item) => item.expenseId === payment.id)) {
      results.push({ expenseId: payment.id, status: "none" });
      continue;
    }
    const day = businessDateKey(payment.date);
    const candidates: MatchCommitment[] = [];
    for (const row of active) {
      if (!canPayCashflow({ kind: row.kind, direction: row.direction, contactId: row.contactId ?? null }, payment)) continue;
      const open = dates.get(row.id)!
        .filter((item) => item.status !== "paid" && item.status !== "skipped" && (row.kind === "debt" || (item.effectiveDay ?? item.dueDay) <= addDays(day, 400)))
        .map((item) => ({ dueDay: item.dueDay, effectiveDay: item.effectiveDay ?? item.dueDay, remaining: item.remaining, undated: item.undated, estimated: item.estimated }));
      if (!open.length) continue;
      const brand = row.catalogSlug ? catalog.get(row.catalogSlug) : undefined;
      candidates.push({
        id: row.id, title: row.title, kind: row.kind, contactId: row.contactId ?? null, contactName: row.contactName ?? null,
        beneficiaryName: row.beneficiaryName, provider: row.provider, open,
        aliases: brand ? [brand.name, brand.nameAr, ...brand.aliases, ...brand.matchTokens] : [],
        hints: hints.filter((hint) => hint.cashflowId === row.id).map((hint) => ({ kind: hint.kind, value: hint.value, weight: hint.weight })),
      });
    }
    const magnitude = Math.abs(Number(payment.amount));
    const logItems = payment.classificationLogId ? readings.get(payment.classificationLogId) : undefined;
    const read = filedAsRead(payment.parsedMetadata) && logItems
      ? readingItemFor(logItems, { amount: magnitude, readingItemId: storedReadingItemId(payment.parsedMetadata) })
      : null;
    // The school named in one item cannot be used to settle another item in the same sentence.
    const text = read?.clause ?? (Array.isArray(logItems) && logItems.length > 1
      ? ""
      : `${payment.description ?? ""} ${payment.rawText ?? ""}`);
    const decision = decideMatch({
      id: payment.id, amount: magnitude, text,
      contactId: payment.contactId ?? null, day, sender: senderOf(payment.parsedMetadata),
      ...(read?.reading.commitmentId ? { suggestedCashflowId: read.reading.commitmentId } : {}),
    }, candidates);
    const titleOf = (id: number) => active.find((row) => row.id === id)?.title ?? "";
    if (decision.status === "linked" && autoLink) {
      const settlementIds = await settleMatchedPayment(user, decision.cashflowId, payment.id, decision.allocations, decision.pin);
      await afterLink(user, decision.cashflowId, payment.id).catch((err) => log.warn({ err, event: "commitments.learn_failed", userId: user.userId }, "Learning from a link failed"));
      const row = active.find((item) => item.id === decision.cashflowId)!;
      const after = await settlementsOf(user, [row.id]);
      const list = wholeSchedule(row, after, businessDateKey());
      const linked = list.find((item) => item.dueDay === decision.allocations.at(-1)!.dueDay);
      results.push({
        expenseId: payment.id, status: "linked", cashflowId: row.id, title: row.title, dueDays: decision.allocations.map((item) => item.dueDay),
        number: linked?.number ?? null, total: linked?.total ?? null, remainingAmount: progressOf(row, list, businessDateKey()).remainingAmount, settlementIds,
        ...(decision.priceChange ? { priceChange: decision.priceChange } : {}),
      });
      continue;
    }
    const ask = decision.status === "linked"
      ? [{ cashflowId: decision.cashflowId, dueDay: decision.allocations[0].dueDay, amount: decision.allocations[0].amount }]
      : decision.status === "ask" ? decision.candidates : [];
    if (!ask.length) {
      results.push({ expenseId: payment.id, status: "none" });
      continue;
    }
    const candidatesOut = ask.map((item) => ({ ...item, title: titleOf(item.cashflowId) }));
    await db.insert(commitmentQuestions).values({
      userId: user.userId, userType: user.userType, kind: "link", dedupeKey: `link:${payment.id}`, expenseId: payment.id,
      candidates: candidatesOut,
    // Asked once: a sweep that meets the payment again leaves an answered question as it is.
    }).onDuplicateKeyUpdate({ set: { kind: "link" } });
    const [question] = await db.select({ id: commitmentQuestions.id }).from(commitmentQuestions).where(and(
      eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType), eq(commitmentQuestions.dedupeKey, `link:${payment.id}`),
    )).limit(1);
    results.push({ expenseId: payment.id, status: "ask", questionId: question?.id, candidates: candidatesOut });
  }
  return results;
}

/**
 * The loan a debt began with, recorded after the debt was added as a commitment ("سلفت هدى 700" typed later): the same
 * person and amount, moving the way the debt began, on or before the day it was added. The debt then starts from this
 * entry, so the person's balance counts it once.
 */
async function recordsOpening(user: CoachUser, active: CommitmentRow[], payment: typeof expenses.$inferSelect): Promise<boolean> {
  const day = businessDateKey(payment.date);
  const debt = active.find((row) => {
    const total = row.kind === "debt" ? plannedDebtTotal(row) : null;
    return total !== null && row.contactId != null && row.contactId === payment.contactId && !row.originExpenseId && !row.openingRecorded
      && day <= row.createdDay && total.eq(new Decimal(payment.amount).abs()) && isLoanRow(payment, row.direction === "in" ? "outgoing" : "incoming");
  });
  if (!debt) return false;
  await db.update(scheduledCashflows).set({ originExpenseId: payment.id, openingRecorded: plannedDebtTotal(debt)!.toFixed(2) })
    .where(and(own(user), eq(scheduledCashflows.id, debt.id)));
  debt.originExpenseId = payment.id;
  return true;
}

/**
 * A sentence that names a commitment but no amount ("دفعت نتفليكس", "دفعت قسط التلاجة"): the commitment and its open
 * date, so the app offers one button that records and links it. Null when no single commitment is named strongly, or
 * when what it came to is not known.
 */
export async function commitmentForSentence(user: CoachUser, text: string) {
  // This shortcut supplies an amount from the schedule. A contradicted reading
  // or an amount the user already stated must go through normal confirmation.
  if (!isPaidCommitmentNarration(text) || numberMentions(text).length) return null;
  const [mustRestate] = await db.select({ id: pendingClarifications.id }).from(pendingClarifications).where(and(
    eq(pendingClarifications.userId, user.userId), eq(pendingClarifications.userType, user.userType),
    eq(pendingClarifications.status, "pending"), eq(pendingClarifications.originalText, text),
    sql`JSON_UNQUOTE(JSON_EXTRACT(${pendingClarifications.contextData}, '$.restateSentence')) = 'true'`,
  )).limit(1);
  if (mustRestate) return null;
  const rows = (await loadCommitments(user)).filter((row) => row.status === "active");
  if (!rows.length) return null;
  const words = new Set(matchTokens(text));
  const catalog = await catalogFor(rows.map((row) => row.catalogSlug));
  const settled = await settlementsOf(user, rows.map((row) => row.id));
  const today = businessDateKey();
  const named = rows.filter((row) => {
    const brand = row.catalogSlug ? catalog.get(row.catalogSlug) : undefined;
    const probe: MatchCommitment = {
      id: row.id, title: row.title, kind: row.kind, contactId: null, contactName: row.contactName ?? null,
      beneficiaryName: row.beneficiaryName, provider: row.provider,
      aliases: brand ? [brand.name, brand.nameAr, ...brand.aliases, ...brand.matchTokens] : [], hints: [], open: [{ dueDay: today, effectiveDay: today, remaining: 1 }],
    };
    return decideMatch({ id: 0, amount: 1, text, contactId: null, day: today }, [probe]).status === "linked";
  });
  if (named.length !== 1 || !words.size) return null;
  const [row] = named;
  const open = wholeSchedule(row, settled.filter((item) => item.cashflowId === row.id), today)
    .filter((item) => item.status !== "paid" && item.status !== "skipped" && (item.undated || (item.effectiveDay ?? item.dueDay) <= addDays(today, 10)));
  const next = open[0];
  // The button records the amount it shows: a bill that varies, or one nobody gave an amount, is asked about instead.
  if (!next || next.remaining === null || next.estimated) return null;
  return { cashflowId: row.id, title: row.title, dueDay: next.dueDay, amount: next.remaining, number: next.number ?? null, total: next.total ?? null };
}

// ─── Questions the app asks when it opens ───

/** Days to wait before asking once more when the person answered «لسه» on a passed date. */
const NOT_YET_REASK_DAYS = 3;

/**
 * Due dates that passed without a payment ("اتدفع؟"), and payments waiting for "which one is it?". A date is asked
 * starting the day after it was due (never on the due day itself), and an answer of «لسه» asks once more after a few
 * days. A date an open question already offers for a payment is not asked about apart: that payment may be the one.
 * A question offers only dates still open, and goes when none of its dates is.
 */
export async function pendingQuestions(user: CoachUser) {
  const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
  const today = businessDateKey();
  const reaskBefore = addDays(today, -NOT_YET_REASK_DAYS);
  const asked = await db.select().from(commitmentQuestions).where(and(eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType)))
    .orderBy(desc(commitmentQuestions.createdAt)).limit(500);
  const answered = new Set(
    asked
      .filter((item) => {
        if (item.status === "open") return false;
        // First «لسه» snoozes for a few days and asks once more; the second («not_yet_final») or «skip» stops asking.
        if (item.kind === "due_check" && item.answer === "not_yet" && item.answeredAt && businessDateKey(item.answeredAt) <= reaskBefore) {
          return false;
        }
        return true;
      })
      .map((item) => item.dedupeKey),
  );
  const rows = (await loadCommitments(user)).filter((row) => row.status === "active");
  const keyOf = (item: { cashflowId: number; dueDay: string }) => `${item.cashflowId}:${item.dueDay}`;
  const waiting = asked.filter((item) => item.kind === "link" && item.status === "open" && item.expenseId).slice(0, 50);
  type Candidate = { cashflowId: number; title: string; dueDay: string; amount: number | null };
  const candidatesOf = (item: (typeof waiting)[number]) => (item.candidates as Candidate[] | null) ?? [];
  // The dates a waiting payment was offered are read on their own commitments; the rest need the last weeks alone.
  const offeredIds = new Set(waiting.flatMap(candidatesOf).map((item) => item.cashflowId));
  const offeredRows = rows.filter((row) => offeredIds.has(row.id));
  const open = new Set([...schedulesOf(offeredRows, await settlementsOf(user, offeredRows.map((row) => row.id)), today).values()].flat()
    .filter((item) => item.status !== "paid" && item.status !== "skipped").map(keyOf));
  const waitingExpenses = waiting.length ? await db.select({ id: expenses.id, amount: expenses.amount, description: expenses.description, date: expenses.date })
    .from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType), inArray(expenses.id, waiting.map((item) => item.expenseId!)))) : [];
  const paidAlready = waiting.length ? await db.select({ expenseId: cashflowSettlements.expenseId }).from(cashflowSettlements).where(and(
    eq(cashflowSettlements.userId, user.userId), eq(cashflowSettlements.userType, user.userType), inArray(cashflowSettlements.expenseId, waiting.map((item) => item.expenseId!)),
  )) : [];
  const links = waiting.flatMap((item) => {
    const payment = waitingExpenses.find((expense) => expense.id === item.expenseId);
    const candidates = candidatesOf(item).filter((candidate) => open.has(keyOf(candidate)));
    if (!payment || !candidates.length || paidAlready.some((settlement) => settlement.expenseId === payment.id)) return [];
    return [{
      id: item.id, key: item.dedupeKey, expenseId: item.expenseId, candidates,
      expense: { id: payment.id, amount: Math.abs(Number(payment.amount)), description: payment.description, date: payment.date },
    }];
  }).slice(0, 10);
  const offered = new Set(links.flatMap((item) => item.candidates.map(keyOf)));
  const dueChecks: Array<Occurrence & { key: string }> = [];
  if (settings.commitments_due_prompt_enabled !== "false") {
    const since = addDays(today, -60);
    const yesterday = addDays(today, -1);
    for (const item of occurrences(rows, await settlementsBetween(user, rows, since, yesterday), since, yesterday, today)) {
      if (item.undated || item.status === "paid" || item.status === "skipped" || item.status === "partial" || offered.has(keyOf(item))) continue;
      const key = `due:${keyOf(item)}`;
      if (!answered.has(key)) dueChecks.push({ ...item, key });
    }
  }
  return { today, dueChecks: dueChecks.sort((a, b) => a.dueDay.localeCompare(b.dueDay)).slice(0, 5), links };
}

/**
 * The answer to a question. Due check: `not_yet` ("لسه") says the date is not paid, asks once more a few days later,
 * and stops on the second `not_yet`; `skip` ("تخطي") only stops asking, so nobody knows whether it was paid;
 * `paid_off_records` says someone else paid it. "I paid it" is not an answer here: the app shows the payments it could
 * be (`paymentsFor`), and either links one or records what was paid, with its amount, day and account (`payDue`).
 * Link: a candidate's `cashflowId:dueDay`, or `none`.
 */
export async function answerQuestion(user: CoachUser, input: { key: string; answer: string }) {
  const markAnswered = async (status: "answered" | "skipped", fields: Partial<typeof commitmentQuestions.$inferInsert> = {}, storedAnswer = input.answer) => {
    const value = storedAnswer.slice(0, 40);
    await db.insert(commitmentQuestions).values({
      userId: user.userId, userType: user.userType, kind: input.key.startsWith("due:") ? "due_check" : "link", dedupeKey: input.key,
      status, answer: value, answeredAt: new Date(), ...fields,
    }).onDuplicateKeyUpdate({ set: { status, answer: value, answeredAt: new Date() } });
  };
  const due = /^due:(\d+):(\d{4}-\d{2}-\d{2})$/.exec(input.key);
  if (due) {
    const cashflowId = Number(due[1]);
    const dueDay = due[2];
    await ownedRow(user, cashflowId);
    if (input.answer === "not_yet" || input.answer === "skip") {
      let storedAnswer = input.answer;
      if (input.answer === "not_yet") {
        const [prior] = await db.select({ answer: commitmentQuestions.answer }).from(commitmentQuestions).where(and(
          eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType), eq(commitmentQuestions.dedupeKey, input.key),
        )).limit(1);
        if (prior?.answer === "not_yet" || prior?.answer === "not_yet_final") {
          storedAnswer = "not_yet_final";
        }
      }
      await markAnswered("skipped", { cashflowId, dueDay }, storedAnswer);
      return { status: input.answer === "skip" ? "skipped" as const : "not_paid" as const };
    }
    if (input.answer === "paid_off_records") {
      const result = await payDue(user, { cashflowId, dueDay, record: false });
      await markAnswered("answered", { cashflowId, dueDay });
      return { status: "paid" as const, settlementId: result.settlementId, expenseId: null };
    }
    throw bad("الإجابة دي مش معروفة.");
  }
  const [question] = await db.select().from(commitmentQuestions).where(and(
    eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType), eq(commitmentQuestions.dedupeKey, input.key),
  )).limit(1);
  if (!question || question.kind !== "link" || !question.expenseId) throw new TRPCError({ code: "NOT_FOUND", message: "السؤال ده مش موجود." });
  if (input.answer === "none") {
    await markAnswered("answered");
    return { status: "none" as const };
  }
  const [cashflowPart, dueDay] = input.answer.split(":");
  const candidate = ((question.candidates as Array<{ cashflowId: number; dueDay: string }>) ?? [])
    .find((item) => item.cashflowId === Number(cashflowPart) && item.dueDay === dueDay);
  if (!candidate) throw bad("اختار واحد من الاختيارات.");
  const result = await linkExpense(user, { expenseId: question.expenseId, cashflowId: candidate.cashflowId, dueDay: candidate.dueDay, matchedBy: "question" });
  await markAnswered("answered");
  return { status: "linked" as const, settlementId: result.id, expenseId: question.expenseId };
}

// ─── The old installment plans ───

/**
 * Turns each active `installment_plans` row of the user into a fixed commitment once (the plan keeps its row and gets
 * the commitment's id, so old apps reading `expense.listInstallmentPlans` keep working). Its word becomes a learned
 * phrase; what it counted as paid becomes the installments paid before. Its next date is unknown: the commitment
 * starts undated and the app asks for it.
 */
export async function migrateInstallmentPlans(user: CoachUser): Promise<number> {
  const plans = await db.select().from(installmentPlans).where(and(
    eq(installmentPlans.userId, user.userId), eq(installmentPlans.userType, user.userType), eq(installmentPlans.status, "active"), isNull(installmentPlans.cashflowId),
  ));
  let moved = 0;
  for (const plan of plans) {
    const [existing] = await db.select({ id: scheduledCashflows.id }).from(scheduledCashflows).where(and(own(user), eq(scheduledCashflows.installmentPlanId, plan.id))).limit(1);
    let id = existing?.id;
    if (!id) {
      ({ id } = await createCashflow(user, {
        kind: "installment", shape: "fixed", direction: "out", title: plan.title, amount: Number(plan.monthlyAmount), recurrence: "monthly",
        startDay: null, certainty: "confirmed", source: "user", installmentPlanId: plan.id,
        occurrenceCount: plan.totalInstallments, paidBeforeCount: Math.min(plan.totalInstallments, plan.paidBefore),
      }));
    }
    const phrase = learnedPhrase(plan.keyword);
    if (phrase) await adjustHint(user, id, "phrase", phrase, 1);
    await db.update(installmentPlans).set({ cashflowId: id }).where(and(eq(installmentPlans.id, plan.id), eq(installmentPlans.userId, user.userId), eq(installmentPlans.userType, user.userType)));
    moved += 1;
  }
  return moved;
}
