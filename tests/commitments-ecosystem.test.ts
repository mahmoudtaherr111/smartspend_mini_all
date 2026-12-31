import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq, or } from "drizzle-orm";
import { db } from "../api/queries/connection";
import {
  cashflowSettlements, commitmentHints, commitmentOverrides, commitmentQuestions, commitmentReminders, commitmentScheduleItems,
  expenseDailyRollups, expenses, inAppNotifications, installmentPlans, localUsers, scheduledCashflows, subscriptionCatalog, userContacts,
} from "../db/schema";
import { commitmentsRouter } from "../api/commitments-router";
import { coachRouter } from "../api/coach-router";
import { expenseRouter } from "../api/expense-router";
import { addDays } from "../api/services/coach/schedule";
import { businessDateKey, shiftMonthKey } from "../api/lib/app-time";
import { upcoming } from "../api/services/coach/cashflows";
import { deliverCommitmentReminders } from "../api/services/coach/reminders";
import * as samePayment from "../api/lib/capture/same-payment";
import { DatabaseBusyError } from "../api/queries/limits";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

const user = { userId: 88_951, userType: "local" };
const context = { user: { id: user.userId, type: "local", role: "user", plan: "free", name: "Commitments Test", email: null } } as never;
const commitments = commitmentsRouter.createCaller(context);
const coach = coachRouter.createCaller(context);
const ledger = expenseRouter.createCaller(context);
const today = businessDateKey();

async function clean() {
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  const scope = <T extends { userId: typeof expenses.userId; userType: typeof expenses.userType }>(table: T) =>
    and(eq(table.userId, user.userId), eq(table.userType, user.userType));
  for (const table of [cashflowSettlements, commitmentHints, commitmentOverrides, commitmentQuestions, commitmentReminders, commitmentScheduleItems,
    scheduledCashflows, installmentPlans, inAppNotifications, expenses, userContacts, expenseDailyRollups] as const) {
    await db.delete(table).where(scope(table as never));
  }
  await db.delete(localUsers).where(eq(localUsers.id, user.userId));
}

beforeEach(async () => {
  await clean();
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  await db.insert(localUsers).values({ id: user.userId, phone: "syn-commit", name: "Synthetic", password: "synthetic" });
  const [netflix] = await db.select().from(subscriptionCatalog).where(eq(subscriptionCatalog.slug, "netflix")).limit(1);
  if (!netflix) {
    await db.insert(subscriptionCatalog).values({
      slug: "netflix", name: "Netflix", nameAr: "نتفليكس", matchTokens: ["netflix.com", "netflix"], categoryId: "subscriptions",
      subCategoryId: "streaming", cycle: "monthly", origin: "seed",
    });
  }
});
afterAll(clean);

const spend = (description: string, amount: number, category: string, subCategory = "عام") =>
  ledger.create({ description, rawText: description, amount, category, subCategory, type: "expense", source: "voice" });

describe("the commitments ecosystem (docs/decisions/0051-commitments-ecosystem.md)", () => {
  itWithDatabase("links «دفعت قسط التلاجة» to the installment on its own and counts it, and an undo teaches", async () => {
    const { id } = await commitments.create({ shape: "fixed", kind: "installment", title: "قسط التلاجة", provider: "فاليو", amount: 1500, remainingCount: 3, paidBeforeCount: 9, startDay: addDays(today, 2) });
    const saved = await spend("دفعت قسط التلاجة", 1500, "أقساط وفوايد", "أقساط");
    expect(saved.commitmentLinks?.[0]).toMatchObject({ status: "linked", cashflowId: id, number: 10, total: 12, remainingAmount: 3000 });
    const overview = await commitments.overview();
    expect(overview.items.find((item) => item.id === id)?.progress).toMatchObject({ paidCount: 10, totalCount: 12, remainingAmount: 3000 });
    const settlementId = saved.commitmentLinks![0].settlementIds![0];
    await commitments.unlink({ settlementId });
    const [hint] = await db.select().from(commitmentHints).where(and(eq(commitmentHints.cashflowId, id), eq(commitmentHints.kind, "phrase")));
    expect(hint.weight).toBeLessThan(1);
  });

  itWithDatabase("knows «دفعت نتفلكس» as the Netflix subscription, spelled either way", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "subscription", title: "نتفليكس", catalogSlug: "netflix", amount: 240, startDay: today });
    const saved = await spend("دفعت نتفلكس", 240, "اشتراكات", "منصات مشاهدة");
    expect(saved.commitmentLinks?.[0]).toMatchObject({ status: "linked", cashflowId: id });
    // Picked from the catalog: filed under the catalog's own subcategory, not «عام».
    const [row] = await db.select().from(scheduledCashflows).where(eq(scheduledCashflows.id, id));
    expect([row.category, row.subCategory]).toEqual(["اشتراكات", "منصات مشاهدة"]);
    const month = await commitments.month({ month: today.slice(0, 7) });
    expect(month.find((item) => item.cashflowId === id)).toMatchObject({ catalogSlug: "netflix", status: "paid" });
    expect(await commitments.forSentence({ text: "دفعت netflix" })).toBeNull(); // paid already: nothing open to offer
  });

  itWithDatabase("never takes «دهان الشقة» for the flat's installment, and asks nothing", async () => {
    await commitments.create({ shape: "fixed", kind: "property", title: "قسط الشقة", amount: 30000, remainingCount: 20, startDay: addDays(today, 3), intervalCount: 3 });
    const saved = await spend("دهان الشقة", 3000, "سكن", "صيانة");
    expect(saved.commitmentLinks?.[0]?.status).toBe("none");
    expect((await commitments.questions()).links).toEqual([]);
  });

  itWithDatabase("files «دفعت 5000 مصاريف مدرسة محمد ابني» under education, and asks which child when it is unclear", async () => {
    const mohamed = await commitments.create({
      shape: "schedule", kind: "school", title: "مدرسة محمد", beneficiaryName: "محمد", beneficiaryRelation: "ابن",
      items: [{ dueDay: addDays(today, -1), amount: 5000, label: "القسط الأول" }, { dueDay: addDays(today, 90), amount: 4000, label: "القسط التاني" }],
    });
    await commitments.create({
      shape: "schedule", kind: "school", title: "مدرسة ملك", beneficiaryName: "ملك", beneficiaryRelation: "بنت",
      items: [{ dueDay: addDays(today, -1), amount: 4000 }],
    });
    const saved = await spend("دفعت 5000 مصاريف مدرسة محمد ابني", 5000, "تعليم", "مدرسة");
    expect(saved.commitmentLinks?.[0]).toMatchObject({ status: "linked", cashflowId: mohamed.id, number: 1, total: 2 });
    const asked = await spend("دفعت قسط المدرسة", 4000, "تعليم", "مدرسة");
    expect(asked.commitmentLinks?.[0]?.status).toBe("ask");
    const { links } = await commitments.questions();
    expect(links).toHaveLength(1);
    const malak = links[0].candidates.find((candidate) => candidate.title === "مدرسة ملك")!;
    await commitments.answer({ key: links[0].key, answer: `${malak.cashflowId}:${malak.dueDay}` });
    expect((await commitments.questions()).links).toEqual([]);
  });

  itWithDatabase("keeps a debt with Farida: her repayment links by the person, what is left shows", async () => {
    const { id } = await commitments.create({ shape: "balance", kind: "debt", direction: "in", contactName: "فريدة", contactRelation: "أخت", totalAmount: 1000, repayment: "flexible" });
    const [debt] = await db.select().from(scheduledCashflows).where(eq(scheduledCashflows.id, id));
    const back = await ledger.create({
      description: "فريدة رجعتلي", rawText: "فريدة رجعتلي 500", amount: 500, category: "تحويل", subCategory: "دين/سلفة",
      type: "transfer", direction: "incoming", movementKind: "loan", contactId: debt.contactId!, source: "voice",
    });
    expect(back.commitmentLinks?.[0]).toMatchObject({ status: "linked", cashflowId: id, remainingAmount: 500 });
  });

  itWithDatabase("adds a debt already partly repaid: what was repaid counts, what is left shows", async () => {
    const { id } = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "خالد", contactRelation: "صاحبي", totalAmount: 3000, paidSoFar: 1000, repayment: "flexible" });
    const { items } = await commitments.overview();
    expect(items.find((item) => item.id === id)?.progress.remainingAmount).toBe(2000);
    await expect(commitments.create({ shape: "balance", kind: "debt", contactName: "خالد", totalAmount: 500, paidSoFar: 500, repayment: "flexible" })).rejects.toThrow();
  });

  itWithDatabase("asks «اتدفع؟» only after a due date passes; «لسه» snoozes and asks once more; «دفعته» records it", async () => {
    const yesterday = addDays(today, -1);
    const rent = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار الشقة", amount: 4000, startDay: yesterday });
    const gym = await commitments.create({ shape: "recurring", kind: "subscription", title: "الجيم", amount: 500, startDay: yesterday });
    const dueToday = await commitments.create({ shape: "recurring", kind: "bill", title: "النت", amount: 350, startDay: today });
    const { dueChecks } = await commitments.questions();
    expect(dueChecks.map((item) => item.cashflowId).sort()).toEqual([rent.id, gym.id].sort());
    expect(dueChecks.map((item) => item.cashflowId)).not.toContain(dueToday.id);
    await commitments.answer({ key: `due:${rent.id}:${yesterday}`, answer: "not_yet" });
    const paid = await commitments.pay({ cashflowId: gym.id, dueDay: yesterday });
    const [row] = await db.select().from(expenses).where(eq(expenses.id, paid.expenseId!));
    expect([row.category, row.subCategory, Math.abs(Number(row.amount))]).toEqual(["اشتراكات", "عام", 500]);
    expect((await commitments.questions()).dueChecks).toEqual([]);
    const overview = await commitments.overview();
    expect(overview.due.find((item) => item.cashflowId === rent.id)?.status).toBe("unconfirmed");
  });

  itWithDatabase("sets up a gam3eya with its payout on the user's turn", async () => {
    const { id, payoutId } = await commitments.create({ shape: "gam3eya", kind: "gam3eya", title: "جمعية الشغل", amount: 1000, occurrenceCount: 10, gam3eyaTurn: 6, startDay: "2026-01-05" });
    const [payout] = await db.select().from(scheduledCashflows).where(eq(scheduledCashflows.id, payoutId!));
    expect([payout.parentId, payout.direction, payout.startDay, Number(payout.amount)]).toEqual([id, "in", "2026-06-05", 10000]);
  });

  itWithDatabase("takes two shares of a gam3eya: pays both every month and collects on each share's turn", async () => {
    const { id } = await commitments.create({ shape: "gam3eya", kind: "gam3eya", title: "جمعية العيلة", amount: 1000, occurrenceCount: 10, gam3eyaTurns: [7, 3], startDay: "2026-01-05" });
    const rows = await db.select().from(scheduledCashflows).where(or(eq(scheduledCashflows.id, id), eq(scheduledCashflows.parentId, id)));
    const share = rows.find((row) => row.id === id)!;
    expect(Number(share.amount)).toBe(2000);
    expect(rows.filter((row) => row.parentId === id).map((row) => [row.startDay, Number(row.amount)]).sort()).toEqual([["2026-03-05", 10000], ["2026-07-05", 10000]]);
    const { items } = await commitments.overview();
    expect(items.find((item) => item.id === id)?.payouts).toHaveLength(2);
    await expect(commitments.create({ shape: "gam3eya", kind: "gam3eya", amount: 1000, occurrenceCount: 10, gam3eyaTurns: [4, 4], startDay: "2026-01-05" })).rejects.toThrow();
  });

  itWithDatabase("reminds once per stage, however many times the job runs", async () => {
    await commitments.create({ shape: "recurring", kind: "bill", title: "النت", amount: 450, startDay: addDays(today, 3), remindHour: 0 });
    const first = await deliverCommitmentReminders();
    const second = await deliverCommitmentReminders();
    const bell = await db.select().from(inAppNotifications).where(and(eq(inAppNotifications.userId, user.userId), eq(inAppNotifications.userType, user.userType)));
    expect(first.sent).toBeGreaterThanOrEqual(1);
    expect(second.sent).toBe(0);
    expect(bell.map((item) => item.title)).toEqual(["النت قرّب"]);
  });

  itWithDatabase("moves an old installment plan into a commitment once, keeping its word", async () => {
    const [plan] = await db.insert(installmentPlans).values({ userId: user.userId, userType: user.userType, title: "قسط الموبايل", keyword: "فاليو", monthlyAmount: "800.00", totalInstallments: 12, paidBefore: 4 });
    await commitments.overview();
    await commitments.overview();
    const moved = await db.select().from(scheduledCashflows).where(and(eq(scheduledCashflows.userId, user.userId), eq(scheduledCashflows.installmentPlanId, Number(plan.insertId))));
    expect(moved).toHaveLength(1);
    expect([moved[0].shape, moved[0].occurrenceCount, moved[0].paidBeforeCount]).toEqual(["fixed", 12, 4]);
  });
});

describe("what a save says about commitments", () => {
  itWithDatabase("is left for the app to ask when some of the rows were saved by an earlier request", async () => {
    await commitments.create({ shape: "fixed", kind: "installment", title: "قسط التلاجة", provider: "فاليو", amount: 1500, remainingCount: 3, startDay: addDays(today, 2) });
    const row = (clientRequestId: string, description: string, amount: number, category: string, subCategory: string) =>
      ({ description, rawText: description, amount, category, subCategory, type: "expense" as const, source: "voice" as const, clientRequestId });
    const first = row("test-told-first-01", "دفعت قسط التلاجة", 1500, "أقساط وفوايد", "أقساط");
    const second = row("test-told-second-1", "تاكسي", 50, "مواصلات", "تاكسي");
    const saved = await ledger.batchCreate([first]);
    expect(saved).toMatchObject({ commitmentLinks: [expect.objectContaining({ status: "linked" })], samePayments: [] });
    const mixed = await ledger.batchCreate([first, second]);
    expect(mixed.ids).toHaveLength(2);
    expect(mixed).not.toHaveProperty("commitmentLinks");
    expect(await commitments.linksFor({ expenseIds: mixed.ids })).toContainEqual(expect.objectContaining({ status: "linked" }));
  });

  itWithDatabase("never turns a save that went through into a failure", async () => {
    const busy = vi.spyOn(samePayment, "samePaymentsOf").mockRejectedValue(new DatabaseBusyError("statement"));
    try {
      const saved = await spend("تاكسي", 50, "مواصلات", "تاكسي");
      expect(saved).toMatchObject({ success: true, id: expect.any(Number) });
      expect(saved).not.toHaveProperty("commitmentLinks");
      expect(busy).toHaveBeenCalled();
    } finally {
      busy.mockRestore();
    }
  });
});

describe("a save whose answer was lost is one commitment, not two", () => {
  const owned = (extra?: ReturnType<typeof eq>) => db.select().from(scheduledCashflows).where(and(
    eq(scheduledCashflows.userId, user.userId), eq(scheduledCashflows.userType, user.userType), ...(extra ? [extra] : []),
  ));

  itWithDatabase("returns the first save's commitment when the same key comes again", async () => {
    const input = { shape: "fixed" as const, kind: "installment" as const, title: "قسط الموبايل", amount: 800, remainingCount: 5, startDay: addDays(today, 5), clientRequestId: "test-retry-fixed-01" };
    const first = await commitments.create(input);
    expect(await commitments.create(input)).toEqual(first);
    expect(await owned()).toHaveLength(1);
    // A different save is a different commitment, even with the same fields.
    await commitments.create({ ...input, clientRequestId: "test-retry-fixed-02" });
    expect(await owned()).toHaveLength(2);
  });

  itWithDatabase("keeps a two-share gam3eya's payouts, a school's dates and a debt's earlier payments once", async () => {
    const gam3eya = { shape: "gam3eya" as const, kind: "gam3eya" as const, title: "جمعية الشغل", amount: 1000, occurrenceCount: 10, gam3eyaTurns: [2, 7], startDay: addDays(today, 3), clientRequestId: "test-retry-gam3eya" };
    const made = await commitments.create(gam3eya);
    expect(made.payoutId).not.toBeNull();
    expect(await commitments.create(gam3eya)).toEqual(made);
    expect(await owned(eq(scheduledCashflows.parentId, made.id))).toHaveLength(2);

    const school = { shape: "schedule" as const, kind: "school" as const, title: "مصاريف المدرسة", clientRequestId: "test-retry-school",
      items: [{ dueDay: addDays(today, -20), amount: 5000 }, { dueDay: addDays(today, 40), amount: 5000 }], paidSoFar: 5000 };
    const term = await commitments.create(school);
    expect(await commitments.create(school)).toEqual(term);
    const items = await db.select().from(commitmentScheduleItems).where(eq(commitmentScheduleItems.cashflowId, term.id));
    expect(items).toHaveLength(2);
    const paid = await db.select().from(cashflowSettlements).where(eq(cashflowSettlements.cashflowId, term.id));
    expect(paid).toHaveLength(1);

    const debt = { shape: "balance" as const, kind: "debt" as const, contactName: "سامح", totalAmount: 3000, paidSoFar: 1000, repayment: "flexible" as const, clientRequestId: "test-retry-debt" };
    const owed = await commitments.create(debt);
    expect(await commitments.create(debt)).toEqual(owed);
    expect(await db.select().from(cashflowSettlements).where(eq(cashflowSettlements.cashflowId, owed.id))).toHaveLength(1);
  });

  itWithDatabase("makes one commitment when two tries of one save arrive at the same moment", async () => {
    const input = { shape: "recurring" as const, kind: "subscription" as const, title: "شاهد", amount: 120, startDay: addDays(today, 2), clientRequestId: "test-retry-race" };
    const [a, b] = await Promise.all([commitments.create(input), commitments.create(input)]);
    expect(a.id).toBe(b.id);
    expect(await owned()).toHaveLength(1);
  });

  itWithDatabase("writes nothing when the save is refused, so a corrected retry is the only row", async () => {
    await expect(commitments.create({ shape: "gam3eya", kind: "gam3eya", title: "جمعية", amount: 500, occurrenceCount: 6, gam3eyaTurns: [2, 9], startDay: today, clientRequestId: "test-retry-refused" }))
      .rejects.toThrow();
    expect(await owned()).toHaveLength(0);
  });
});

describe("paying a date records one payment, or none when the date refuses it", () => {
  const payments = () => db.select().from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType)));
  const sub = () => commitments.create({ shape: "recurring", kind: "subscription", title: "شاهد", amount: 120, startDay: addDays(today, 2) });

  itWithDatabase("leaves nothing in the ledger when the amount is more than the date owes", async () => {
    const { id } = await sub();
    await expect(commitments.pay({ cashflowId: id, dueDay: addDays(today, 2), amount: 300120 })).rejects.toThrow();
    expect(await payments()).toHaveLength(0);
    await expect(commitments.pay({ cashflowId: id, dueDay: addDays(today, 2) })).resolves.toMatchObject({ expenseId: expect.any(Number) });
    expect(await payments()).toHaveLength(1);
  });

  itWithDatabase("returns the first payment when the same key comes again, also after its link was undone", async () => {
    const { id } = await sub();
    const input = { cashflowId: id, dueDay: addDays(today, 2), clientRequestId: "test-pay-retry-01" };
    const first = await commitments.pay(input);
    expect(await commitments.pay(input)).toEqual(first);
    expect(await payments()).toHaveLength(1);
    await commitments.unlink({ settlementId: first.settlementId });
    const again = await commitments.pay(input);
    expect(again.expenseId).toBe(first.expenseId);
    expect(await payments()).toHaveLength(1);
  });

  itWithDatabase("makes one payment when two tries of one tap arrive at the same moment", async () => {
    const { id } = await sub();
    const input = { cashflowId: id, dueDay: addDays(today, 2), clientRequestId: "test-pay-race-01" };
    const [a, b] = await Promise.all([commitments.pay(input), commitments.pay(input)]);
    expect(a.expenseId).toBe(b.expenseId);
    expect(await payments()).toHaveLength(1);
  });

  itWithDatabase("answers «اتدفع بره التسجيل» sent twice with the same result, and takes a second part of a debt", async () => {
    const debt = await commitments.create({ shape: "balance", kind: "debt", contactName: "سامح", totalAmount: 3000, paidSoFar: 1000, repayment: "flexible" });
    const part = { cashflowId: debt.id, dueDay: today, amount: 500, record: false, clientRequestId: "test-off-records-01" };
    const first = await commitments.pay(part);
    expect(await commitments.pay(part)).toEqual(first);
    await commitments.pay({ ...part, clientRequestId: "test-off-records-02" });
    expect((await commitments.detail({ id: debt.id })).commitment.progress.remainingAmount).toBe(1000);
    expect(await payments()).toHaveLength(0);

    const rent = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار", amount: 4000, startDay: today });
    const declared = await commitments.answer({ key: `due:${rent.id}:${today}`, answer: "paid_off_records" });
    expect(await commitments.answer({ key: `due:${rent.id}:${today}`, answer: "paid_off_records" })).toMatchObject({ settlementId: declared.settlementId });
  });
});

describe("the 2026-12 commitment fixes: the person as evidence, the month paid, prices and varying bills", () => {
  itWithDatabase("links «دفعت الإيجار» to the rent even when the landlord is not on the payment", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار الشقة", contactName: "عم سيد", contactRelation: "صاحب الشقة", amount: 5000, startDay: today });
    const saved = await spend("دفعت الإيجار", 5000, "سكن", "إيجار");
    expect(saved.commitmentLinks?.[0]).toMatchObject({ status: "linked", cashflowId: id });
  });

  itWithDatabase("keeps a raise from reopening the month paid at the old price", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "subscription", title: "نتفليكس", catalogSlug: "netflix", amount: 240, startDay: today });
    await commitments.pay({ cashflowId: id, dueDay: today, record: false });
    await commitments.update({ id, amount: 270 });
    const now = await commitments.month({ month: today.slice(0, 7) });
    expect(now.find((item) => item.cashflowId === id && item.dueDay === today)).toMatchObject({ status: "paid", amount: 240 });
    // The new price is the price from the next date on.
    const next = addDays(today, 32).slice(0, 7);
    const ahead = await commitments.month({ month: next });
    expect(ahead.find((item) => item.cashflowId === id)?.amount).toBe(270);
  });

  itWithDatabase("lets the person link a charge above the price to its month by hand", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "subscription", title: "شاهد", amount: 240, startDay: today });
    const charge = await spend("اشتراك فيديو", 270, "اشتراكات", "منصات مشاهدة");
    await commitments.link({ expenseId: charge.id!, cashflowId: id, dueDay: today });
    const month = await commitments.month({ month: today.slice(0, 7) });
    expect(month.find((item) => item.cashflowId === id)).toMatchObject({ status: "paid", amount: 270 });
  });

  itWithDatabase("links a Netflix charge whose price moved a little, pins that month and says the price changed", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "subscription", title: "نتفليكس", catalogSlug: "netflix", amount: 240, startDay: today });
    const saved = await spend("NETFLIX.COM", 270, "اشتراكات", "منصات مشاهدة");
    expect(saved.commitmentLinks?.[0]).toMatchObject({ status: "linked", cashflowId: id, priceChange: { from: 240, to: 270 } });
    const month = await commitments.month({ month: today.slice(0, 7) });
    expect(month.find((item) => item.cashflowId === id)).toMatchObject({ status: "paid", amount: 270 });
  });

  itWithDatabase("makes a commitment from a payment, paid for its first date by that payment", async () => {
    const charge = await spend("اشتراك الجيم", 900, "ترفيه", "رياضة وجيم");
    const { id } = await commitments.create({ shape: "recurring", kind: "other", title: "الجيم", amount: 900, startDay: today, originExpenseId: charge.id! });
    const month = await commitments.month({ month: today.slice(0, 7) });
    expect(month.find((item) => item.cashflowId === id)).toMatchObject({ status: "paid" });
  });

  itWithDatabase("closes a varying bill with whatever it came to", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "bill", title: "الكهربا", amount: 400, amountVaries: true, startDay: today });
    const saved = await spend("دفعت الكهربا", 612.5, "فواتير", "كهرباء");
    expect(saved.commitmentLinks?.[0]).toMatchObject({ status: "linked", cashflowId: id });
    const month = await commitments.month({ month: today.slice(0, 7) });
    expect(month.find((item) => item.cashflowId === id)).toMatchObject({ status: "paid", amount: 612.5 });
  });

  itWithDatabase("applies a new price to unpaid due dates today and overdue, keeps paid months pinned, and links SMS at the new price", async () => {
    const [claude] = await db.select().from(subscriptionCatalog).where(eq(subscriptionCatalog.slug, "claude")).limit(1);
    if (!claude) {
      await db.insert(subscriptionCatalog).values({
        slug: "claude", name: "Claude", nameAr: "كلود", aliases: ["Anthropic"], matchTokens: ["claude.ai subscription", "anthropic", "claude.ai"],
        categoryId: "subscriptions", subCategoryId: "ai_tools", cycle: "monthly", origin: "seed",
      });
    }
    const { id } = await commitments.create({
      shape: "recurring", kind: "subscription", title: "كلود", catalogSlug: "claude",
      amount: 1100, startDay: today, paymentMethod: "card",
    });

    // Editing before today's date is paid must update today everywhere (hub, calendar month, coach overview) — never pin it at 1100.
    await commitments.update({ id, amount: 700 });
    const overview = await commitments.overview();
    expect(overview.items.find((item) => item.id === id)?.progress.next).toMatchObject({ dueDay: today, amount: 700, remaining: 700 });
    const month = await commitments.month({ month: today.slice(0, 7) });
    expect(month.find((item) => item.cashflowId === id && item.dueDay === today)).toMatchObject({ status: "due", amount: 700, remaining: 700 });
    const calendar = await coach.overview();
    expect(calendar.due.find((item) => item.cashflowId === id && item.dueDay === today)).toMatchObject({ status: "due", amount: 700, remaining: 700 });

    // A captured bank SMS charging 700 EGP links and settles today's date automatically.
    const sms = await ledger.create({
      description: "CLAUDE.AI SUBSCRIPTION", rawText: "CLAUDE.AI SUBSCRIPTION 700 EGP",
      amount: 700, category: "اشتراكات", subCategory: "أدوات ذكاء اصطناعي", type: "expense", source: "sms",
    });
    expect(sms.commitmentLinks?.[0]).toMatchObject({ status: "linked", cashflowId: id, dueDays: [today] });

    // Lowering the price later keeps today's already-paid 700 pinned and never conflicts.
    await commitments.update({ id, amount: 500 });
    const afterLower = await commitments.month({ month: today.slice(0, 7) });
    expect(afterLower.find((item) => item.cashflowId === id && item.dueDay === today)).toMatchObject({ status: "paid", amount: 700 });
  });

  itWithDatabase("clears a stale unpaid amount override up to today when saving the commitment price", async () => {
    const { id } = await commitments.create({
      shape: "recurring", kind: "subscription", title: "كلود", amount: 700, startDay: today, paymentMethod: "card",
    });
    await db.insert(commitmentOverrides).values({
      userId: user.userId, userType: user.userType, cashflowId: id, dueDay: today, action: "amount", newDay: null, amount: "1100.00",
    });

    await commitments.update({ id, amount: 700 });
    const month = await commitments.month({ month: today.slice(0, 7) });
    expect(month.find((item) => item.cashflowId === id && item.dueDay === today)).toMatchObject({ status: "due", amount: 700, remaining: 700 });
  });

  itWithDatabase("preserves pre-startDay historical settlements in windowed queries so moved counted plans never invent phantom installments", async () => {
    // Fixed dates: 6-installment plan with 2 historical Nov/Dec 2025 payments moved to Jan–Apr 2026, all 6 paid.
    const fixed = await commitments.create({
      shape: "fixed", kind: "installment", title: "لابتوب", amount: 1000,
      startDay: "2025-11-22", occurrenceCount: 6, remainingCount: 6,
    });
    await commitments.pay({ cashflowId: fixed.id, dueDay: "2025-11-22", record: false });
    await commitments.pay({ cashflowId: fixed.id, dueDay: "2025-12-22", record: false });
    await commitments.update({ id: fixed.id, startDay: "2026-01-05" });
    for (const day of ["2026-01-05", "2026-02-05", "2026-03-05", "2026-04-05"]) {
      await commitments.pay({ cashflowId: fixed.id, dueDay: day, record: false });
    }
    const fixedWindow = await upcoming(user, "2026-05-01", "2026-06-30", "2026-05-10");
    expect(fixedWindow.filter((item) => item.cashflowId === fixed.id)).toEqual([]);

    // Relative to today: 6 installments (-7..-2 months) with 2 historical payments well before the 60-day window.
    const monthAt = (delta: number) => shiftMonthKey(today.slice(0, 7), delta);
    const live = await commitments.create({
      shape: "fixed", kind: "installment", title: "موبايل", amount: 1000,
      startDay: `${monthAt(-7)}-22`, occurrenceCount: 6, remainingCount: 6,
    });
    await commitments.pay({ cashflowId: live.id, dueDay: `${monthAt(-7)}-22`, record: false });
    await commitments.pay({ cashflowId: live.id, dueDay: `${monthAt(-6)}-22`, record: false });
    await commitments.update({ id: live.id, startDay: `${monthAt(-5)}-05` });
    for (const delta of [-5, -4, -3, -2]) {
      await commitments.pay({ cashflowId: live.id, dueDay: `${monthAt(delta)}-05`, record: false });
    }

    const questions = await commitments.questions();
    expect(questions.dueChecks.filter((item) => item.cashflowId === live.id)).toEqual([]);

    const recentUpcoming = await upcoming(user, addDays(today, -60), addDays(today, 60), today);
    expect(recentUpcoming.filter((item) => item.cashflowId === live.id && item.status !== "paid")).toEqual([]);

    const overview = await coach.overview();
    expect(overview.due.filter((item) => item.cashflowId === live.id && item.status !== "paid")).toEqual([]);
    expect(overview.position.occurrences.filter((item) => item.cashflowId === live.id)).toEqual([]);
  });
});
