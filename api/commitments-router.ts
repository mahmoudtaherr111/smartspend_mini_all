/**
 * The commitments screens of the app and everything that pays a commitment (docs/decisions/0051-commitments-ecosystem.md):
 * the hub, one commitment with all its dates, the calendar's month, the fixed fields of each shape, paying a date,
 * linking or unlinking a recorded payment, and the questions the app asks when it opens. Every procedure is the
 * signed-in user's own (api/services/coach/commitments.ts).
 */
import { z } from "zod";
import { SUBSCRIPTION_KINDS } from "../contracts/capture";
import {
  catalogBrandOutputSchema,
  commitmentDetailOutputSchema,
  commitmentLinkOutputSchema,
  commitmentQuestionsOutputSchema,
  commitmentsDefaultsOutputSchema,
  commitmentsOverviewOutputSchema,
  dueDateOutputSchema,
  possiblePaymentOutputSchema,
  sentenceCommitmentOutputSchema,
} from "../contracts/mobile-outputs";
import { router, commitmentsProcedure } from "./middleware";
import { ExpenseInputLimits } from "../contracts/constants";
import { getSystemSettings } from "./lib/settings-cache";
import { CASHFLOW_KINDS } from "./services/coach/cashflows";
import {
  PAYMENT_METHODS,
  SHAPES,
  answerQuestion,
  commitmentDetail,
  commitmentForSentence,
  commitmentsMonth,
  commitmentsOverview,
  createCommitment,
  linkExpense,
  linksForExpenses,
  payDue,
  paymentsFor,
  pendingQuestions,
  replaceScheduleItems,
  setCommitmentStatus,
  setOverride,
  settlePast,
  subscriptionChoices,
  unlinkSettlement,
  updateCommitment,
} from "./services/coach/commitments";
import { isCalendarDay } from "./services/coach/schedule";

const day = z.string().refine(isCalendarDay, "اختار يوم موجود بالشكل 2026-09-30");
const amount = z.number().positive().max(ExpenseInputLimits.amountMax);
const name = z.string().trim().min(2).max(60);
const items = z.array(z.object({ dueDay: day, amount, label: z.string().trim().max(80).nullable().optional() })).max(120);
const reminder = {
  remindDaysBefore: z.number().int().min(0).max(30).nullable().optional(),
  remindHour: z.number().int().min(0).max(23).nullable().optional(),
  remindersEnabled: z.boolean().optional(),
};

const fields = z.object({
  shape: z.enum(SHAPES),
  kind: z.enum(CASHFLOW_KINDS),
  title: z.string().trim().max(120).nullable().optional(),
  direction: z.enum(["in", "out"]).optional(),
  provider: z.string().trim().max(80).nullable().optional(),
  catalogSlug: z.string().regex(/^[a-z0-9_]{2,60}$/).nullable().optional(),
  contactId: z.number().int().positive().nullable().optional(),
  contactName: name.nullable().optional(),
  contactRelation: z.string().trim().max(40).nullable().optional(),
  beneficiaryContactId: z.number().int().positive().nullable().optional(),
  beneficiaryName: name.nullable().optional(),
  beneficiaryRelation: z.string().trim().max(40).nullable().optional(),
  amount: amount.nullable().optional(),
  amountVaries: z.boolean().optional(),
  recurrence: z.enum(["once", "weekly", "monthly", "yearly"]).optional(),
  intervalCount: z.number().int().min(1).max(12).optional(),
  startDay: day.nullable().optional(),
  endDay: day.nullable().optional(),
  occurrenceCount: z.number().int().min(1).max(600).nullable().optional(),
  remainingCount: z.number().int().min(1).max(600).nullable().optional(),
  paidBeforeCount: z.number().int().min(0).max(600).nullable().optional(),
  totalAmount: amount.nullable().optional(),
  repayment: z.enum(["once", "installments", "flexible"]).optional(),
  items: items.optional(),
  paidSoFar: amount.nullable().optional(),
  gam3eyaTurn: z.number().int().min(1).max(60).nullable().optional(),
  gam3eyaTurns: z.array(z.number().int().min(1).max(60)).min(1).max(3).nullable().optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).nullable().optional(),
  category: z.string().trim().max(100).nullable().optional(),
  subCategory: z.string().trim().max(100).nullable().optional(),
  originExpenseId: z.number().int().positive().nullable().optional(),
  /** The app's key for this save, the same on every retry, so a save whose answer was lost is not made twice. */
  clientRequestId: z.string().trim().min(8).max(64).regex(/^[A-Za-z0-9:_-]+$/).optional(),
  ...reminder,
});

const me = (ctx: { user: { id: number | string; type: string } }) => ({ userId: Number(ctx.user.id), userType: ctx.user.type });

export const commitmentsRouter = router({
  /** The hub: every commitment with where it stands, the open dates, and this month's totals. */
  overview: commitmentsProcedure.output(commitmentsOverviewOutputSchema).query(({ ctx }) => commitmentsOverview(me(ctx))),

  /** One commitment with each of its dates and the payments linked to each. */
  detail: commitmentsProcedure.input(z.object({ id: z.number().int().positive() })).output(commitmentDetailOutputSchema).query(({ ctx, input }) => commitmentDetail(me(ctx), input.id)),

  /** The dates of one month, for the calendar: a subscription's logo on its day. */
  month: commitmentsProcedure.input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) })).output(z.array(dueDateOutputSchema)).query(({ ctx, input }) => commitmentsMonth(me(ctx), input.month)),

  /** The known subscriptions (Netflix, Shahid…) with their names, colours and logos. */
  // With `kinds`, the companies of those kinds instead (decision 0066); without, the subscriptions, as before.
  subscriptions: commitmentsProcedure.input(z.object({ kinds: z.array(z.enum(SUBSCRIPTION_KINDS)).min(1).max(6) }).optional())
    .output(z.array(catalogBrandOutputSchema))
    .query(({ input }) => subscriptionChoices(input?.kinds)),

  /** The reminder the admin set as default, shown in the forms. */
  defaults: commitmentsProcedure.output(commitmentsDefaultsOutputSchema).query(async () => {
    const settings = await getSystemSettings().catch(() => ({} as Record<string, string>));
    const number = (key: string, fallback: number) => {
      const value = Number.parseInt(settings[key] ?? "", 10);
      return Number.isFinite(value) ? value : fallback;
    };
    return { remindDaysBefore: number("commitments_remind_days_default", 3), remindHour: number("commitments_remind_hour_default", 10) };
  }),

  create: commitmentsProcedure.input(fields).mutation(({ ctx, input }) => createCommitment(me(ctx), input, ctx.user.plan)),

  /**
   * After adding a commitment whose dates had begun (`create` returns them as `past`): the ones already paid. They are
   * paid off the records, and the others stay unpaid without being asked about again.
   */
  settlePast: commitmentsProcedure
    .input(z.object({
      id: z.number().int().positive(),
      paid: z.array(z.object({ cashflowId: z.number().int().positive(), dueDay: day })).max(600),
    }))
    .mutation(async ({ ctx, input }) => {
      await settlePast(me(ctx), input.id, input.paid);
      return { success: true };
    }),

  update: commitmentsProcedure
    .input(z.object({
      id: z.number().int().positive(),
      title: z.string().trim().min(2).max(120).optional(),
      amount: amount.nullable().optional(),
      amountVaries: z.boolean().optional(),
      startDay: day.nullable().optional(),
      endDay: day.nullable().optional(),
      recurrence: z.enum(["once", "weekly", "monthly", "yearly"]).optional(),
      intervalCount: z.number().int().min(1).max(12).optional(),
      occurrenceCount: z.number().int().min(1).max(600).nullable().optional(),
      paidBeforeCount: z.number().int().min(0).max(600).optional(),
      totalAmount: amount.nullable().optional(),
      provider: z.string().trim().max(80).nullable().optional(),
      paymentMethod: z.enum(PAYMENT_METHODS).nullable().optional(),
      category: z.string().trim().max(100).nullable().optional(),
      subCategory: z.string().trim().max(100).nullable().optional(),
      ...reminder,
    }))
    .mutation(async ({ ctx, input }) => {
      const { id, ...patch } = input;
      await updateCommitment(me(ctx), id, patch);
      return { success: true };
    }),

  /** Resuming what is owed in all returns `past`, like `create`: the unpaid dates behind, to answer with `settlePast`. */
  setStatus: commitmentsProcedure
    .input(z.object({ id: z.number().int().positive(), status: z.enum(["active", "paused", "ended"]) }))
    .mutation(async ({ ctx, input }) => {
      const { past } = await setCommitmentStatus(me(ctx), input.id, input.status);
      return { success: true, past };
    }),

  /** One date: skip it this time, move it, or another amount; `action` null clears the change. */
  setOverride: commitmentsProcedure
    .input(z.object({
      id: z.number().int().positive(),
      dueDay: day,
      action: z.enum(["skip", "move", "amount"]).nullable(),
      newDay: day.nullable().optional(),
      amount: amount.nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      await setOverride(me(ctx), input.id, input.dueDay, input.action ? { action: input.action, newDay: input.newDay, amount: input.amount } : null);
      return { success: true };
    }),

  replaceItems: commitmentsProcedure
    .input(z.object({ id: z.number().int().positive(), items }))
    .mutation(async ({ ctx, input }) => {
      await replaceScheduleItems(me(ctx), input.id, input.items);
      return { success: true };
    }),

  /** The payments already recorded that may be this date's, shown before recording one: "was it one of these?". */
  paymentsFor: commitmentsProcedure
    .input(z.object({ cashflowId: z.number().int().positive(), dueDay: day }))
    .output(z.array(possiblePaymentOutputSchema))
    .query(({ ctx, input }) => paymentsFor(me(ctx), input)),

  /**
   * "دفعته": records the payment where the commitment files it and links it; `record` false: paid off the records.
   * `date` is the day it was paid, `acceptMore` the person's word that it came to more than the date asks.
   */
  pay: commitmentsProcedure
    .input(z.object({
      cashflowId: z.number().int().positive(),
      dueDay: day,
      amount: amount.nullable().optional(),
      record: z.boolean().default(true),
      walletId: z.number().int().positive().nullable().optional(),
      date: day.nullable().optional(),
      clientRequestId: z.string().min(1).max(64).nullable().optional(),
      acceptMore: z.boolean().optional(),
    }))
    .mutation(({ ctx, input }) => payDue(me(ctx), input)),

  link: commitmentsProcedure
    .input(z.object({ expenseId: z.number().int().positive(), cashflowId: z.number().int().positive(), dueDay: day, amount: amount.nullable().optional() }))
    .mutation(({ ctx, input }) => linkExpense(me(ctx), input)),

  /** Unlinks a payment; the payment itself stays in the ledger. */
  unlink: commitmentsProcedure
    .input(z.object({ settlementId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      await unlinkSettlement(me(ctx), input.settlementId);
      return { success: true };
    }),

  /** Asked when the app opens: dates that passed without a payment, and payments waiting for "which one?". */
  questions: commitmentsProcedure.output(commitmentQuestionsOutputSchema).query(({ ctx }) => pendingQuestions(me(ctx))),

  answer: commitmentsProcedure
    .input(z.object({ key: z.string().min(3).max(80), answer: z.string().min(2).max(40) }))
    .mutation(({ ctx, input }) => answerQuestion(me(ctx), input)),

  /** After a save: which commitment each payment paid, or the question to ask about it. */
  linksFor: commitmentsProcedure
    .input(z.object({ expenseIds: z.array(z.number().int().positive()).min(1).max(100) }))
    .output(z.array(commitmentLinkOutputSchema))
    .query(({ ctx, input }) => linksForExpenses(me(ctx), input.expenseIds)),

  /** A sentence that names a commitment with no amount ("دفعت نتفليكس"): the date it would pay, for one button. */
  forSentence: commitmentsProcedure
    .input(z.object({ text: z.string().trim().min(2).max(500) }))
    .output(sentenceCommitmentOutputSchema.nullable())
    .query(({ ctx, input }) => commitmentForSentence(me(ctx), input.text)),
});
