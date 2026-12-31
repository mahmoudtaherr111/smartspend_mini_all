import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { db } from "../api/queries/connection";
import {
  captureMarkers, cashflowSettlements, commitmentHints, commitmentOverrides, commitmentQuestions, commitmentScheduleItems, expenseDailyRollups,
  expenses, localUsers, scheduledCashflows, systemSettings, userBusinesses, userContacts, userWallets,
} from "../db/schema";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { commitmentsRouter } from "../api/commitments-router";
import { coachRouter } from "../api/coach-router";
import { expenseRouter } from "../api/expense-router";
import { profileRouter } from "../api/profile-router";
import { walletRouter } from "../api/wallet-router";
import { cashAccountOf } from "../api/lib/capture/wallet-links";
import { runDataRetentionJob } from "../api/jobs/data-retention-job";
import { addDays } from "../api/services/coach/schedule";
import { businessDateKey } from "../api/lib/app-time";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

// Five people take the tests in turn: one alone would come near the 300 requests a minute an account may make.
const FIRST_ID = 8_896_700;
let turn = 0;
const user = { userId: FIRST_ID, userType: "local" };
const signedIn = { id: user.userId, type: "local", role: "user", plan: "free", name: "Standing Test", email: null };
const context = { user: signedIn } as never;
const commitments = commitmentsRouter.createCaller(context);
const coach = coachRouter.createCaller(context);
const ledger = expenseRouter.createCaller(context);
const profile = profileRouter.createCaller(context);
const today = businessDateKey();
const ago = (days: number) => addDays(today, -days);

async function clean() {
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  for (const table of [cashflowSettlements, commitmentHints, commitmentOverrides, commitmentQuestions, commitmentScheduleItems,
    scheduledCashflows, expenses, userContacts, expenseDailyRollups, userWallets, userBusinesses, captureMarkers] as const) {
    await db.delete(table).where(and(eq(table.userId, user.userId), eq(table.userType, user.userType)));
  }
  await db.delete(localUsers).where(eq(localUsers.id, user.userId));
}
beforeEach(async () => {
  await clean();
  user.userId = signedIn.id = FIRST_ID + (++turn % 5);
  await clean();
  if (process.env.RUN_DB_INTEGRATION !== "1") return;
  await db.insert(localUsers).values({ id: user.userId, phone: "syn-standing", name: "Synthetic", password: "synthetic" });
});
afterAll(clean);

const rows = () => db.select().from(expenses).where(and(eq(expenses.userId, user.userId), eq(expenses.userType, user.userType))).orderBy(expenses.id);
const loan = (amount: number, direction: "incoming" | "outgoing", over: Record<string, unknown> = {}) => ledger.create({
  type: "transfer", category: "تحويل", subCategory: "دين/سلفة", amount, direction, description: "سلفة", rawText: "سلفة", source: "manual", ...over,
} as never);
const spend = (description: string, amount: number, day: string, category = "سكن", subCategory = "إيجار") => ledger.create({
  description, rawText: description, amount, category, subCategory, type: "expense", source: "manual", date: `${day}T10:00:00Z`,
} as never);
const people = async () => {
  const { balances, owedToYou, youOwe } = await ledger.getDebtBalances();
  return { owedToYou, youOwe, rows: Object.fromEntries(balances.map((item) => [item.name, item.balance])) };
};
const progress = async (id: number) => (await commitments.detail({ id })).commitment.progress;

describe("what a person owes is one figure, whichever screen recorded it", () => {
  itWithDatabase("counts a debt entered as a commitment, and its repayments bring it down", async () => {
    const { id } = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "أحمد", totalAmount: 6000, repayment: "installments", amount: 1000, occurrenceCount: 6, startDay: today });
    expect(await people()).toEqual({ owedToYou: 0, youOwe: 6000, rows: { "أحمد": -6000 } });
    await commitments.pay({ cashflowId: id, dueDay: today });
    await commitments.pay({ cashflowId: id, dueDay: (await commitments.detail({ id })).dates[1].dueDay });
    expect(await people()).toEqual({ owedToYou: 0, youOwe: 4000, rows: { "أحمد": -4000 } });
    // Nothing was written as income or spending for the money borrowed before.
    expect(await rows()).toHaveLength(2);
  });

  itWithDatabase("counts money owed to the person the same way, and what was repaid off the records", async () => {
    const { id } = await commitments.create({ shape: "balance", kind: "debt", direction: "in", contactName: "منى", totalAmount: 3000, paidSoFar: 1000, repayment: "flexible" });
    expect((await people()).rows).toEqual({ "منى": 2000 });
    const [due] = (await commitments.detail({ id })).dates;
    await commitments.pay({ cashflowId: id, dueDay: due.dueDay, amount: 500 });
    expect((await people()).rows).toEqual({ "منى": 1500 });
    expect((await progress(id)).remainingAmount).toBe(1500);
  });

  itWithDatabase("does not count a loan twice when its entry is already in the ledger, before or after", async () => {
    await loan(1000, "incoming", { personName: "سامح" });
    await loan(500, "incoming", { personName: "سامح" });
    await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "سامح", totalAmount: 1500, repayment: "flexible" });
    expect((await people()).rows).toEqual({ "سامح": -1500 });
    // Another debt of the same amount is another debt.
    const second = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "سامح", totalAmount: 1500, repayment: "once", startDay: today });
    expect((await people()).rows).toEqual({ "سامح": -3000 });
    await commitments.setStatus({ id: second.id, status: "ended" });

    await commitments.create({ shape: "balance", kind: "debt", direction: "in", contactName: "هدى", totalAmount: 700, repayment: "flexible" });
    const typed = await loan(700, "outgoing", { personName: "هدى" });
    expect((await people()).rows).toMatchObject({ "هدى": 700 });
    // The entry the debt began with is gone: the debt itself still stands.
    await ledger.delete({ id: typed.id! });
    expect((await people()).rows).toMatchObject({ "هدى": 700 });
  });

  itWithDatabase("closes what is left when the debt is stopped", async () => {
    const { id } = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "أحمد", totalAmount: 6000, repayment: "flexible" });
    await commitments.pay({ cashflowId: id, dueDay: today, amount: 2000 });
    await commitments.setStatus({ id, status: "ended" });
    expect(await people()).toEqual({ owedToYou: 0, youOwe: 0, rows: {} });
  });

  itWithDatabase("keeps a settled person settled after they are deleted, and an open balance under their name", async () => {
    const { id: karim } = await profile.addContact({ name: "كريم" });
    const { id: nadia } = await profile.addContact({ name: "نادية" });
    const { id: shop } = await profile.addContact({ name: "حسن" });
    for (const amount of [100, 200, 300]) {
      await loan(amount, "outgoing", { contactId: karim });
      await loan(amount, "incoming", { contactId: karim });
    }
    await loan(400, "outgoing", { contactId: nadia });
    const lunch = await spend("غدا", 90, today, "أكل وشرب", "مطاعم");
    await ledger.update({ id: lunch.id!, contactId: shop } as never);
    for (const id of [karim, nadia, shop]) await profile.deleteContact({ id });
    expect(await people()).toEqual({ owedToYou: 400, youOwe: 0, rows: { "نادية": 400 } });
    const { contacts } = await profile.listContacts({});
    expect(contacts).toEqual([]);
    // Nobody with no loans is kept.
    const kept = await db.select({ name: userContacts.name }).from(userContacts).where(eq(userContacts.userId, user.userId));
    expect(kept.map((item) => item.name).sort()).toEqual(["كريم", "نادية"].sort());
    // Naming them again brings back the same person.
    await loan(400, "incoming", { personName: "نادية" });
    expect((await people()).rows).toEqual({});
    expect((await profile.listContacts({})).contacts.map((item) => item.name)).toEqual(["نادية"]);
  });

  itWithDatabase("keeps «أبو علي», «أبو أحمد», «محمد» and «أم محمد» four people", async () => {
    await loan(500, "outgoing", { personName: "أبو علي" });
    await loan(500, "incoming", { personName: "أبو أحمد" });
    await loan(100, "outgoing", { personName: "محمد" });
    await loan(300, "incoming", { personName: "أم محمد" });
    expect((await people()).rows).toEqual({ "أبو علي": 500, "أبو أحمد": -500, "محمد": 100, "أم محمد": -300 });
    // The same person spelled without hamza, or added by hand first, is the same person.
    await loan(200, "incoming", { personName: "ابو علي" });
    expect((await people()).rows).toMatchObject({ "أبو علي": 300 });
  });

  itWithDatabase("keeps relatives known by whose they are apart, and two people of one name", async () => {
    const lent: Array<[string, number]> = [["ابن عمي", 500], ["ابن خالي", -500], ["مرات أخويا", 300], ["مرات ابني", -300], ["محمد أخويا", 200], ["محمد صاحبي", -200]];
    for (const [personName, amount] of lent) await loan(Math.abs(amount), amount > 0 ? "outgoing" : "incoming", { personName });
    const named = { "ابن عمي": 500, "ابن خالي": -500, "مرات أخويا": 300, "مرات ابني": -300, "محمد": 200, "محمد صاحبك": -200 };
    expect(await people()).toEqual({ owedToYou: 1000, youOwe: 1000, rows: named });
    // Said again, by the sentence or as a reading gives it, each is the same person.
    await loan(50, "outgoing", { personName: "محمد صاحبي" });
    await loan(50, "outgoing", { personName: "محمد", personRelationship: "صاحب" });
    await loan(50, "outgoing", { personName: "محمد" });
    expect((await people()).rows).toEqual({ ...named, "محمد": 250, "محمد صاحبك": -100 });
  });

  itWithDatabase("reads a name with its preposition as the name", async () => {
    await loan(500, "outgoing", { personName: "أحمد" });
    await loan(100, "incoming", { personName: "لأحمد" });
    await loan(40, "outgoing", { personName: "ليلى" });
    expect((await people()).rows).toEqual({ "أحمد": 400, "ليلى": 40 });
  });

  itWithDatabase("brings back a deleted person added again by hand with another spelling", async () => {
    const lent = await loan(500, "outgoing", { personName: "أحمد" });
    const [{ contactId }] = (await rows()).filter((row) => row.id === lent.id);
    await profile.deleteContact({ id: contactId! });
    expect(await profile.addContact({ name: "احمد" })).toMatchObject({ id: contactId });
    await loan(500, "incoming", { personName: "احمد" });
    expect(await people()).toEqual({ owedToYou: 0, youOwe: 0, rows: {} });
    await expect(profile.addContact({ name: "أحمد" })).rejects.toThrow("موجود بالفعل");
  });

  itWithDatabase("counts a typed repayment of any size toward the debt, and ends at nothing owed when it is stopped", async () => {
    for (const [name, amount] of [["أحمد", 1200], ["سامح", 2500], ["كريم", 6000]] as const) {
      const { id } = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: name, totalAmount: 6000, repayment: "installments", amount: 1000, occurrenceCount: 6, startDay: addDays(today, 20) });
      const typed = await loan(amount, "outgoing", { personName: name });
      expect(typed.commitmentLinks?.[0]).toMatchObject({ status: "linked", remainingAmount: 6000 - amount });
      expect((await progress(id)).remainingAmount).toBe(6000 - amount);
      expect((await people()).youOwe).toBe(6000 - amount);
      await commitments.setStatus({ id, status: "ended" });
      expect(await people()).toEqual({ owedToYou: 0, youOwe: 0, rows: {} });
    }
  });

  itWithDatabase("takes an unlinked repayment as the stopped debt's, but never a loan from before it or one said to be apart", async () => {
    await loan(300, "outgoing", { personName: "أحمد", date: `${ago(30)}T10:00:00Z` });
    const { id } = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "أحمد", totalAmount: 6000, repayment: "flexible" });
    // More than the debt: the app asks, and nobody answered.
    await loan(6500, "outgoing", { personName: "أحمد" });
    await commitments.setStatus({ id, status: "ended" });
    expect((await people()).rows).toEqual({ "أحمد": 800 });
    expect((await progress(id)).remainingAmount).toBe(0);

    const other = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "منى", totalAmount: 1000, repayment: "flexible" });
    const apart = await loan(1500, "outgoing", { personName: "منى" });
    await commitments.answer({ key: `link:${apart.id}`, answer: "none" });
    await commitments.setStatus({ id: other.id, status: "ended" });
    expect((await people()).rows).toMatchObject({ "منى": 1500 });
  });

  itWithDatabase("keeps a payment said to be of no commitment apart from a debt that is stopped years later", async () => {
    const { id } = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "منى", totalAmount: 1000, repayment: "flexible" });
    await db.update(scheduledCashflows).set({ createdAt: new Date(`${ago(450)}T08:00:00Z`) }).where(eq(scheduledCashflows.id, id));
    const apart = await loan(1500, "outgoing", { personName: "منى", date: `${ago(420)}T10:00:00Z` });
    const deleted = await loan(1700, "outgoing", { personName: "منى", date: `${ago(420)}T11:00:00Z` });
    for (const payment of [apart, deleted]) await commitments.answer({ key: `link:${payment.id}`, answer: "none" });
    await ledger.delete({ id: deleted.id });
    await db.update(commitmentQuestions).set({ createdAt: new Date(`${ago(420)}T12:00:00Z`) }).where(eq(commitmentQuestions.userId, user.userId));

    await runDataRetentionJob();

    expect((await db.select().from(commitmentQuestions).where(eq(commitmentQuestions.userId, user.userId))).map((question) => question.expenseId)).toEqual([apart.id]);
    await commitments.setStatus({ id, status: "ended" });
    expect((await people()).rows).toEqual({ "منى": 1500 });
  });

  itWithDatabase("counts a loan already typed and partly repaid once when it is added as a debt", async () => {
    await loan(6000, "incoming", { personName: "أحمد", date: `${ago(130)}T10:00:00Z` });
    await loan(1000, "outgoing", { personName: "أحمد", date: `${ago(100)}T10:00:00Z` });
    await loan(1000, "outgoing", { personName: "أحمد", date: `${ago(70)}T10:00:00Z` });
    const made = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "أحمد", totalAmount: 6000, repayment: "installments", amount: 1000, occurrenceCount: 6, startDay: ago(125) });
    expect((await people()).rows).toEqual({ "أحمد": -4000 });
    expect(await progress(made.id)).toMatchObject({ paidCount: 2, remainingAmount: 4000 });
    // Only what the records do not show is asked about, and what is said to be paid beside them comes off.
    expect(made.past.map((due) => due.dueDay)).not.toContain(ago(125));
    await commitments.settlePast({ id: made.id, paid: [{ cashflowId: made.id, dueDay: made.past[0].dueDay }] });
    expect((await people()).rows).toEqual({ "أحمد": -3000 });
    expect((await progress(made.id)).remainingAmount).toBe(3000);

    // Two loans that add up to the debt, with what was repaid given too.
    await loan(2000, "outgoing", { personName: "منى", date: `${ago(60)}T10:00:00Z` });
    await loan(1000, "outgoing", { personName: "منى", date: `${ago(50)}T10:00:00Z` });
    await loan(1000, "incoming", { personName: "منى", date: `${ago(40)}T10:00:00Z` });
    const owed = await commitments.create({ shape: "balance", kind: "debt", direction: "in", contactName: "منى", totalAmount: 3000, paidSoFar: 1000, repayment: "flexible" });
    expect((await people()).rows).toMatchObject({ "منى": 2000 });
    expect((await progress(owed.id)).remainingAmount).toBe(2000);
    await commitments.setStatus({ id: owed.id, status: "ended" });
    expect((await people()).rows).toMatchObject({ "منى": 2000 });
  });

  itWithDatabase("recognizes the loan in the ledger once the person says which dates were paid", async () => {
    await loan(4000, "incoming", { personName: "أحمد" });
    const made = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "أحمد", totalAmount: 6000, repayment: "installments", amount: 1000, occurrenceCount: 6, startDay: ago(125) });
    await commitments.settlePast({ id: made.id, paid: made.past.slice(0, 2).map((due) => ({ cashflowId: made.id, dueDay: due.dueDay })) });
    expect((await people()).rows).toEqual({ "أحمد": -4000 });
    expect((await progress(made.id)).remainingAmount).toBe(4000);
    await commitments.setStatus({ id: made.id, status: "ended" });
    expect((await people()).rows).toEqual({ "أحمد": -4000 });
  });
});

describe("what is due, what was paid and what is left", () => {
  itWithDatabase("counts every installment of a long plan, and every one paid years ago", async () => {
    const flat = await commitments.create({ shape: "fixed", kind: "property", title: "شقة", amount: 10000, startDay: addDays(today, 10), remainingCount: 96, occurrenceCount: 96 });
    expect((await progress(flat.id)).remainingAmount).toBe(960000);
    expect((await commitments.overview()).summary.installmentsLeft).toBe(960000);

    const car = await commitments.create({ shape: "fixed", kind: "installment", title: "العربية", amount: 3000, startDay: "2022-01-10", remainingCount: 48, occurrenceCount: 48 });
    const paid = Array.from({ length: 36 }, (_, index) => `${2022 + Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}-10`);
    await db.insert(cashflowSettlements).values(paid.map((dueDay) => ({ ...user, cashflowId: car.id, dueDay, amount: "3000.00", source: "declared" })));
    expect(await progress(car.id)).toMatchObject({ paidCount: 36, totalCount: 48, paidAmount: 108000, remainingAmount: 36000 });
  });

  itWithDatabase("pays a debt with no date in parts, on the records and off them", async () => {
    const { id } = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "سامح", totalAmount: 3000, repayment: "flexible" });
    // A debt added a while ago keeps its day.
    await db.update(scheduledCashflows).set({ createdAt: new Date(`${ago(500)}T10:00:00Z`) }).where(eq(scheduledCashflows.id, id));
    const [due] = (await commitments.detail({ id })).dates;
    await commitments.pay({ cashflowId: id, dueDay: due.dueDay, amount: 1000 });
    await commitments.pay({ cashflowId: id, dueDay: due.dueDay, amount: 500, record: false });
    expect(await progress(id)).toMatchObject({ paidAmount: 1500, remainingAmount: 1500 });
    // A repayment typed to that person counts too, however old the debt is.
    const typed = await loan(700, "outgoing", { personName: "سامح" });
    expect(typed.commitmentLinks?.[0]).toMatchObject({ status: "linked", remainingAmount: 800 });
    expect((await people()).rows).toEqual({ "سامح": -800 });
  });

  itWithDatabase("keeps what was already late when a debt, a fee or a gam3eya is added", async () => {
    const once = await commitments.create({ shape: "balance", kind: "debt", direction: "in", contactName: "كريم", totalAmount: 6000, repayment: "once", startDay: ago(80) });
    expect(await progress(once.id)).toMatchObject({ remainingAmount: 6000, overdue: 1 });
    expect(once.past).toEqual([]);
    const partly = await commitments.create({ shape: "balance", kind: "debt", direction: "in", contactName: "علي", totalAmount: 6000, repayment: "once", startDay: ago(80), paidSoFar: 2000 });
    expect((await progress(partly.id)).remainingAmount).toBe(4000);
    const six = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "سامح", totalAmount: 6000, repayment: "installments", amount: 1000, occurrenceCount: 6, startDay: ago(130) });
    expect((await progress(six.id)).remainingAmount).toBe(6000);
    const school = await commitments.create({ shape: "schedule", kind: "school", title: "مدرسة", items: [{ dueDay: ago(100), amount: 10000 }, { dueDay: addDays(today, 30), amount: 10000 }] });
    const detail = await commitments.detail({ id: school.id });
    expect(detail.commitment.progress).toMatchObject({ remainingAmount: 20000, overdue: 1 });
    // Saving the dates the edit form was given keeps both.
    await commitments.replaceItems({ id: school.id, items: detail.dates.map((due) => ({ dueDay: due.dueDay, amount: due.amount!, label: due.label })) });
    expect((await progress(school.id)).remainingAmount).toBe(20000);
    // Rent added today still owes nothing from before.
    const rent = await commitments.create({ shape: "recurring", kind: "rent", title: "الإيجار", amount: 4000, startDay: ago(100) });
    expect((await progress(rent.id)).overdue).toBe(0);
    // A one-off amount is owed whenever it is added.
    const fee = await commitments.create({ shape: "recurring", recurrence: "once", kind: "other", title: "رسوم", amount: 5000, startDay: ago(80) });
    expect(await progress(fee.id)).toMatchObject({ remainingAmount: 5000, overdue: 1 });
  });

  itWithDatabase("asks once which past dates were paid, and takes the rest as unpaid", async () => {
    const made = await commitments.create({ shape: "gam3eya", kind: "gam3eya", title: "جمعية", amount: 1000, occurrenceCount: 10, gam3eyaTurn: 2, startDay: ago(100) });
    expect(made.past.length).toBeGreaterThanOrEqual(4);
    const payout = made.past.find((due) => due.direction === "in")!;
    const months = made.past.filter((due) => due.direction === "out");
    await commitments.settlePast({ id: made.id, paid: [payout, ...months.slice(0, 2)].map((due) => ({ cashflowId: due.cashflowId, dueDay: due.dueDay })) });
    expect(await progress(made.id)).toMatchObject({ paidCount: 2, totalCount: 10, remainingAmount: 8000 });
    expect((await commitments.overview()).items[0].payout).toMatchObject({ status: "paid" });
    expect((await commitments.questions()).dueChecks).toEqual([]);
    expect(await rows()).toHaveLength(0);
    // A stranger's commitment is not theirs to settle.
    await expect(commitments.settlePast({ id: made.id, paid: [{ cashflowId: made.id + 9999, dueDay: today }] })).rejects.toThrow();
  });

  itWithDatabase("files a varying bill at what it came to, never at its guess", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "bill", title: "الكهربا", amount: 300, amountVaries: true, startDay: today });
    await expect(commitments.pay({ cashflowId: id, dueDay: today })).rejects.toThrow("اكتب دفعت كام");
    await expect(commitments.answer({ key: `due:${id}:${today}`, answer: "paid_off_records" })).rejects.toThrow("اكتب دفعت كام");
    expect(await rows()).toHaveLength(0);
    await commitments.pay({ cashflowId: id, dueDay: today, amount: 512 });
    expect((await rows()).map((row) => Number(row.amount))).toEqual([512]);
    expect((await commitments.detail({ id })).dates[0]).toMatchObject({ status: "paid", amount: 512, paid: 512 });
    const water = await commitments.create({ shape: "recurring", kind: "bill", title: "المياه", amount: null, amountVaries: true, startDay: today });
    await commitments.pay({ cashflowId: water.id, dueDay: today, amount: 90, record: false });
    expect((await commitments.detail({ id: water.id })).dates[0]).toMatchObject({ status: "paid", paid: 90 });
  });

  itWithDatabase("takes more than a fixed amount only when the person says so", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "الإيجار", amount: 4000, startDay: today });
    await expect(commitments.pay({ cashflowId: id, dueDay: today, amount: 4200 })).rejects.toThrow("أكبر من المطلوب");
    expect(await rows()).toHaveLength(0);
    await commitments.pay({ cashflowId: id, dueDay: today, amount: 4200, acceptMore: true });
    expect((await commitments.detail({ id })).dates[0]).toMatchObject({ status: "paid", amount: 4200, paid: 4200 });
    expect((await rows()).map((row) => Number(row.amount))).toEqual([4200]);

    // On a debt the extra pays the next installments: what is left stays the debt minus what was paid.
    const debt = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "أحمد", totalAmount: 3000, repayment: "installments", amount: 1000, occurrenceCount: 3, startDay: today });
    await commitments.pay({ cashflowId: debt.id, dueDay: today, amount: 1500, acceptMore: true });
    expect(await progress(debt.id)).toMatchObject({ paidCount: 1, remainingAmount: 1500 });
    expect((await people()).rows).toEqual({ "أحمد": -1500 });
  });

  itWithDatabase("files a late payment on its own day and account", async () => {
    const [bank] = await db.insert(userWallets).values({ ...user, name: "البنك", provider: "bank" } as never);
    const { id } = await commitments.create({ shape: "schedule", kind: "school", title: "مدرسة", items: [{ dueDay: ago(40), amount: 900 }] });
    await commitments.pay({ cashflowId: id, dueDay: ago(40), date: ago(40), walletId: Number(bank.insertId) });
    const [row] = await rows();
    expect([businessDateKey(row.date), row.walletId]).toEqual([ago(40), Number(bank.insertId)]);
    const rent = await commitments.create({ shape: "recurring", kind: "rent", title: "الإيجار", amount: 100, startDay: today });
    await expect(commitments.pay({ cashflowId: rent.id, dueDay: today, date: addDays(today, 2) })).rejects.toThrow();
  });
});

describe("a payment already typed is offered, never recorded again", () => {
  const rent = () => commitments.create({ shape: "recurring", kind: "rent", title: "الإيجار", amount: 4000, startDay: ago(20), contactName: "الحاج علي" });

  itWithDatabase("shows the payments that could be this date's, from ten days before it to today", async () => {
    const { id } = await rent();
    const same = await spend("حولت لصاحب البيت", 4000, ago(9));
    const near = await spend("تحويل السكن", 4200, ago(3));
    await spend("سوبر ماركت", 350, ago(8), "أكل وشرب", "سوبر ماركت");
    await spend("إيجار عربية", 4000, ago(60));
    const found = await commitments.paymentsFor({ cashflowId: id, dueDay: ago(20) });
    expect(found.map((item) => item.id).sort()).toEqual([same.id, near.id].sort());
    await commitments.link({ expenseId: near.id!, cashflowId: id, dueDay: ago(20) });
    expect((await commitments.detail({ id })).dates.find((due) => due.dueDay === ago(20))).toMatchObject({ status: "paid", amount: 4200 });
    expect(await rows()).toHaveLength(4);
    await expect(commitments.answer({ key: `due:${id}:${ago(20)}`, answer: "paid" })).rejects.toThrow();
  });

  itWithDatabase("gives the date its price back when a payment linked by mistake is unlinked or deleted", async () => {
    const { id } = await rent();
    const due = async () => (await commitments.detail({ id })).dates.find((date) => date.dueDay === ago(20))!;
    for (const undo of ["unlink", "delete"] as const) {
      const wrong = await spend("تحويل السكن", 3500, ago(18));
      const link = { expenseId: wrong.id!, cashflowId: id, dueDay: ago(20) };
      const { id: settlementId } = await commitments.link(link);
      expect(await due()).toMatchObject({ status: "paid", amount: 3500 });
      // Sent again after a lost answer: the same link, not an error.
      expect(await commitments.link(link)).toMatchObject({ id: settlementId });
      if (undo === "unlink") await commitments.unlink({ settlementId });
      else await ledger.delete({ id: wrong.id! });
      expect(await due()).toMatchObject({ amount: 4000, paid: 0, remaining: 4000 });
    }
    // The amount the person gives the date stands over what the payment closed.
    const less = await spend("تحويل السكن", 3600, ago(18));
    await commitments.link({ expenseId: less.id!, cashflowId: id, dueDay: ago(20) });
    await commitments.setOverride({ id, dueDay: ago(20), action: "amount", amount: 3900 });
    expect(await due()).toMatchObject({ status: "partial", amount: 3900, remaining: 300 });
  });

  itWithDatabase("offers the rent typed with the landlord's other name, and links it when the person says so", async () => {
    const { id } = await rent();
    const typed = await spend("الإيجار لعم علي", 4000, ago(19));
    await ledger.update({ id: typed.id!, contactId: (await profile.addContact({ name: "عم علي" })).id } as never);
    const lunch = await spend("غدا", 4000, ago(19), "أكل وشرب", "مطاعم");
    await ledger.update({ id: lunch.id!, contactId: (await profile.addContact({ name: "سامح" })).id } as never);
    expect((await commitments.paymentsFor({ cashflowId: id, dueDay: ago(20) })).map((item) => item.id)).toEqual([typed.id]);
    await commitments.link({ expenseId: typed.id!, cashflowId: id, dueDay: ago(20) });
    // Editing its words keeps what the person linked.
    await ledger.update({ id: typed.id!, description: "ايجار الشهر" } as never);
    expect((await commitments.detail({ id })).dates.find((date) => date.dueDay === ago(20))).toMatchObject({ status: "paid" });
  });

  itWithDatabase("does not ask «اتدفعت؟» about a date an open question already names", async () => {
    const { id } = await rent();
    const typed = await spend("ايجار الشقة", 4300, ago(18));
    expect(typed.commitmentLinks?.[0]?.status).toBe("ask");
    const asked = await commitments.questions();
    expect(asked.links).toHaveLength(1);
    expect(asked.dueChecks).toEqual([]);
    await commitments.answer({ key: asked.links[0].key, answer: `${id}:${ago(20)}` });
    expect((await commitments.detail({ id })).dates.find((due) => due.dueDay === ago(20))).toMatchObject({ status: "paid" });
    expect((await commitments.questions()).links).toEqual([]);
  });
});

describe("changing or stopping a gam3eya keeps its payout in line", () => {
  itWithDatabase("moves the payout with the amount and the months, and ends with it from either screen", async () => {
    const { id } = await commitments.create({ shape: "gam3eya", kind: "gam3eya", title: "جمعية", amount: 1000, occurrenceCount: 10, gam3eyaTurn: 8, startDay: today });
    await commitments.pay({ cashflowId: id, dueDay: today });
    await commitments.update({ id, title: "جمعية المكتب", amount: 1000, occurrenceCount: 10, startDay: today });
    expect(await progress(id)).toMatchObject({ paidCount: 1, totalCount: 10, remainingAmount: 9000 });
    await commitments.update({ id, amount: 1500, occurrenceCount: 12 });
    expect(await progress(id)).toMatchObject({ paidCount: 1, totalCount: 12, remainingAmount: 16500 });
    expect((await commitments.overview()).items[0].payout).toMatchObject({ amount: 18000 });
    await expect(commitments.update({ id, occurrenceCount: 6 })).rejects.toThrow();
    await coach.updateCashflow({ id, status: "ended" });
    const kept = await db.select({ status: scheduledCashflows.status }).from(scheduledCashflows).where(eq(scheduledCashflows.userId, user.userId));
    expect(kept.map((row) => row.status)).toEqual(["ended", "ended"]);
  });
});

/** A commitment as it stands for someone who added it [days] ago. */
const addedAgo = (id: number, days: number) => db.update(scheduledCashflows)
  .set({ createdAt: new Date(Date.now() - days * 86_400_000) }).where(eq(scheduledCashflows.id, id));
const stoppedAgo = (id: number, days: number) => db.update(scheduledCashflows)
  .set({ stoppedOn: ago(days) }).where(eq(scheduledCashflows.id, id));
const freeUntilPayday = async () => (await coach.overview()).position;

describe("a pause leaves nothing behind it", () => {
  itWithDatabase("skips the dates of a rent that fell inside the pause, and keeps the one that was late before it", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار", amount: 4000, recurrence: "weekly", startDay: ago(40) });
    await addedAgo(id, 41);
    for (const day of [ago(40), ago(33)]) await commitments.pay({ cashflowId: id, dueDay: day, record: false });
    await commitments.setStatus({ id, status: "paused" });
    // Paused twenty days ago, one week late at the time.
    await stoppedAgo(id, 20);
    expect((await progress(id)).overdue).toBe(1);
    expect(await commitments.setStatus({ id, status: "active" })).toEqual({ success: true, past: [] });
    const { dates, commitment } = await commitments.detail({ id });
    expect(dates.filter((due) => due.dueDay < today).map((due) => [due.dueDay, due.status])).toEqual([
      [ago(40), "paid"], [ago(33), "paid"], [ago(26), "overdue"], [ago(19), "skipped"], [ago(12), "skipped"], [ago(5), "skipped"],
    ]);
    expect(commitment.progress.overdue).toBe(1);
    // Pausing again counts from today, not from the first pause.
    await commitments.setStatus({ id, status: "paused" });
    const [row] = await db.select({ stoppedOn: scheduledCashflows.stoppedOn }).from(scheduledCashflows).where(eq(scheduledCashflows.id, id));
    expect(row.stoppedOn).toBe(today);
  });

  itWithDatabase("asks which installments of a plan were paid during the pause: they are still owed until the person says", async () => {
    const { id } = await commitments.create({ shape: "fixed", kind: "installment", title: "التلاجة", amount: 500, recurrence: "weekly", startDay: ago(16), occurrenceCount: 6 });
    await commitments.setStatus({ id, status: "paused" });
    await stoppedAgo(id, 10);
    const { past } = await commitments.setStatus({ id, status: "active" });
    expect(past.map((due) => due.dueDay)).toEqual([ago(16), ago(9), ago(2)]);
    await commitments.settlePast({ id, paid: past.slice(0, 2).map(({ cashflowId, dueDay }) => ({ cashflowId, dueDay })) });
    expect(await progress(id)).toMatchObject({ paidCount: 2, totalCount: 6, remainingAmount: 2000, overdue: 1 });
  });
});

describe("what is free until payday counts what is known to be owed", () => {
  itWithDatabase("takes off the latest unmarked month of a rent, and the older ones only when the person said «لسه»", async () => {
    await db.insert(userWallets).values({ userId: user.userId, userType: user.userType, name: "كاش", provider: "cash", balance: "50000.00", balanceObservedAt: new Date() });
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار", amount: 4000, recurrence: "monthly", startDay: ago(330) });
    await addedAgo(id, 331);
    const before = await freeUntilPayday();
    const dueSoon = before.occurrences.filter((due) => due.dueDay >= today).length;
    expect(before.unmarked.length).toBeGreaterThanOrEqual(9);
    expect(before.duesKnown).toBe(4000 * (1 + dueSoon));
    expect(before.freeBeforeIncome).toBe(50_000 - before.duesKnown);
    // «تخطي» says nothing about the month; «لسه» says it is owed.
    const [first, second] = before.unmarked;
    await commitments.answer({ key: `due:${id}:${first.dueDay}`, answer: "skip" });
    expect((await freeUntilPayday()).duesKnown).toBe(before.duesKnown);
    await commitments.answer({ key: `due:${id}:${second.dueDay}`, answer: "not_yet" });
    const after = await freeUntilPayday();
    expect(after.duesKnown).toBe(before.duesKnown + 4000);
    expect(after.unmarked).toHaveLength(before.unmarked.length - 1);
  });

  itWithDatabase("takes off every late date of a debt or a school whose paid part was given when it was added", async () => {
    await db.insert(userWallets).values({ userId: user.userId, userType: user.userType, name: "كاش", provider: "cash", balance: "50000.00", balanceObservedAt: new Date() });
    const late = async () => (await freeUntilPayday()).occurrences.filter((due) => due.dueDay < today).reduce((sum, due) => sum + (due.remaining ?? 0), 0);
    const debt = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "أحمد", totalAmount: 10000, paidSoFar: 2000, repayment: "installments", amount: 1000, occurrenceCount: 10, startDay: ago(160) });
    const overdue = (await progress(debt.id)).overdue;
    expect(overdue).toBeGreaterThanOrEqual(3);
    expect(await late()).toBe(overdue * 1000);
    await commitments.create({ shape: "schedule", kind: "school", title: "مدرسة", paidSoFar: 1000, items: [
      { dueDay: ago(200), amount: 1000 }, { dueDay: ago(120), amount: 5000 }, { dueDay: ago(30), amount: 3000 }] });
    expect(await late()).toBe(overdue * 1000 + 8000);
    expect((await freeUntilPayday()).unmarked).toEqual([]);
    expect((await commitments.questions()).dueChecks).toEqual([]);
  });

  itWithDatabase("does not take the cash account the app opens for a withdrawal as a balance somebody gave", async () => {
    await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار", amount: 4000, recurrence: "monthly", startDay: today });
    const cash = await db.transaction((tx) => cashAccountOf(tx as never, user as never, true, new Date(Date.now() - 60_000)));
    expect(await freeUntilPayday()).toMatchObject({ duesKnown: 4000, freeBeforeIncome: null, wallets: { count: 1, known: 0 } });
    // The person counts it: from then on it is theirs.
    await walletRouter.createCaller(context).updateWallet({ id: cash!, balance: "0" });
    expect(await freeUntilPayday()).toMatchObject({ freeBeforeIncome: -4000, wallets: { known: 1 } });
  });

  itWithDatabase("says nothing is known to be free while no balance was ever given", async () => {
    await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار", amount: 4000, recurrence: "monthly", startDay: today });
    expect(await freeUntilPayday()).toMatchObject({ duesKnown: 4000, freeBeforeIncome: null, freeWithConfirmedIncome: null, wallets: { count: 0, known: 0 } });
    await db.insert(userWallets).values({ userId: user.userId, userType: user.userType, name: "كاش", provider: "cash" });
    expect(await freeUntilPayday()).toMatchObject({ freeBeforeIncome: null, wallets: { count: 1, known: 0 } });
  });
});

describe("a payment of the person's business", () => {
  itWithDatabase("pays a commitment like any other, keeps its own category, and never a debt", async () => {
    await db.insert(userBusinesses).values({ ...user, name: "المحل", type: "retail" } as never);
    const [{ id: businessId }] = await db.select().from(userBusinesses).where(and(eq(userBusinesses.userId, user.userId), eq(userBusinesses.userType, user.userType)));
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار المحل", amount: 4000, startDay: today });
    const typed = await ledger.create({ description: "إيجار المحل", rawText: "دفعت إيجار المحل 4000", amount: 4000, category: "عمل", subCategory: "مكان", type: "expense", source: "manual", businessId } as never);
    expect(typed.commitmentLinks?.[0]).toMatchObject({ status: "linked", cashflowId: id });
    expect((await commitments.detail({ id })).dates[0]).toMatchObject({ status: "paid", paid: 4000 });
    expect((await rows())[0]).toMatchObject({ businessId, category: "عمل" });
    await commitments.unlink({ settlementId: typed.commitmentLinks![0].settlementIds![0] });
    expect((await commitments.paymentsFor({ cashflowId: id, dueDay: today })).map((item) => item.id)).toEqual([typed.id]);

    const debt = await commitments.create({ shape: "balance", kind: "debt", direction: "out", contactName: "أحمد", totalAmount: 4000, repayment: "once", startDay: today });
    await expect(commitments.link({ expenseId: typed.id!, cashflowId: debt.id, dueDay: today })).rejects.toThrow();
  });
});

describe("editing says when it cannot keep a change", () => {
  itWithDatabase("saves the amount and the day typed for a date over those it was given once, and what was said of it", async () => {
    const [late, next, last] = [ago(100), addDays(today, 30), addDays(today, 90)];
    const { id } = await commitments.create({ shape: "schedule", kind: "school", title: "مدرسة", items: [late, next, last].map((dueDay) => ({ dueDay, amount: 10000 })) });
    await commitments.settlePast({ id, paid: [] });
    await commitments.setOverride({ id, dueDay: next, action: "amount", amount: 9000 });
    await commitments.setOverride({ id, dueDay: late, action: "move", newDay: ago(90) });
    await commitments.setOverride({ id, dueDay: last, action: "skip" });
    const dates = async () => (await commitments.detail({ id })).dates.map((due) => [due.effectiveDay, due.amount, due.status]);
    expect(await dates()).toEqual([[ago(90), 10000, "overdue"], [next, 9000, "due"], [last, 10000, "skipped"]]);
    await commitments.replaceItems({ id, items: [{ dueDay: ago(90), amount: 10000 }, { dueDay: next, amount: 12000 }, { dueDay: last, amount: 10000 }] });
    expect(await dates()).toEqual([[ago(90), 10000, "overdue"], [next, 12000, "due"], [last, 10000, "skipped"]]);
    // A later date passed: the moved one is still known to be unpaid.
    await commitments.replaceItems({ id, items: [{ dueDay: ago(90), amount: 10000 }, { dueDay: ago(5), amount: 12000 }] });
    const position = await freeUntilPayday();
    expect([position.duesKnown, position.unmarked]).toEqual([22000, []]);
  });

  itWithDatabase("refuses to move, change or drop a school date that has a payment, and saves the rest", async () => {
    const [first, second] = [ago(30), addDays(today, 60)];
    const { id } = await commitments.create({ shape: "schedule", kind: "school", title: "مدرسة", items: [{ dueDay: first, amount: 5000, label: "الأول" }, { dueDay: second, amount: 4000 }] });
    await commitments.pay({ cashflowId: id, dueDay: first, record: false });
    const kept = { dueDay: first, amount: 5000, label: "الأول" };
    for (const items of [[{ ...kept, dueDay: ago(25) }], [{ ...kept, amount: 6000 }], [{ dueDay: second, amount: 4000 }]]) {
      await expect(commitments.replaceItems({ id, items })).rejects.toThrow("مدفوعة");
    }
    await expect(commitments.replaceItems({ id, items: [kept, { dueDay: second, amount: 1 }, { dueDay: second, amount: 2 }] })).rejects.toThrow("يوم مختلف");
    await commitments.replaceItems({ id, items: [{ ...kept, label: "المقدم" }, { dueDay: second, amount: 4500 }] });
    expect((await commitments.detail({ id })).dates.map((due) => [due.dueDay, due.amount, due.label])).toEqual([[first, 5000, "المقدم"], [second, 4500, null]]);
  });
});

describe("ended commitments, due-day changes, downward edits, rent matching, due questions and calendar gates", () => {
  itWithDatabase("keeps ended commitments reachable in overview without counting them, and lets them reopen", async () => {
    const { id } = await commitments.create({ shape: "fixed", kind: "installment", title: "قسط العربية", amount: 3000, startDay: today, remainingCount: 4, occurrenceCount: 4 });
    await commitments.pay({ cashflowId: id, dueDay: today, record: false });
    await commitments.setStatus({ id, status: "ended" });

    const overview = await commitments.overview();
    const ended = overview.items.find((item) => item.id === id);
    expect(ended).toMatchObject({ id, status: "ended" });
    expect(overview.due.filter((d) => d.cashflowId === id)).toEqual([]);
    expect(overview.summary.installmentsLeft).toBe(0);
    // Detail still shows full payment history.
    expect((await commitments.detail({ id })).dates.filter((d) => d.status === "paid")).toHaveLength(1);
    // Ended commitments refuse new settlements until reopened.
    const nextDue = (await commitments.detail({ id })).dates.find((d) => d.status !== "paid")!.dueDay;
    await expect(commitments.pay({ cashflowId: id, dueDay: nextDue, record: false })).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(coach.settle({ cashflowId: id, dueDay: nextDue })).rejects.toMatchObject({ code: "CONFLICT" });

    await commitments.setStatus({ id, status: "active" });
    const reopened = await commitments.overview();
    expect(reopened.items.find((item) => item.id === id)?.status).toBe("active");
    expect(reopened.summary.installmentsLeft).toBe(9000);
    await expect(commitments.pay({ cashflowId: id, dueDay: nextDue, record: false })).resolves.toMatchObject({ expenseId: null });
  });

  itWithDatabase("asks instead of auto-linking and refiling when a rent sentence names a car, shop or pitch", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار الشقة", contactName: "عم سيد", amount: 4000, startDay: today });
    for (const [text, category, subCategory] of [
      ["دفعت ايجار العربية في الساحل", "مواصلات", "تأجير سيارات"],
      ["ايجار المحل", "عمل", "مكان"],
      ["ايجار ملعب الكورة", "ترفيه", "رياضة وجيم"],
    ] as const) {
      const saved = await spend(text, 4000, today, category, subCategory);
      expect(saved.commitmentLinks?.[0]).toMatchObject({ status: "ask" });
      const [row] = await db.select().from(expenses).where(eq(expenses.id, saved.id!));
      // Not refiled under housing.
      expect(row.category).toBe(category);
    }
    expect((await commitments.detail({ id })).dates.find((d) => d.dueDay === today)?.status).toBe("due");
  });

  itWithDatabase("trims a linked settlement when its payment is corrected downwards, leaving the date partly paid", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار الشقة", amount: 4000, startDay: today });
    const paid = await commitments.pay({ cashflowId: id, dueDay: today });
    expect((await commitments.detail({ id })).dates.find((d) => d.dueDay === today)).toMatchObject({ status: "paid", paid: 4000, remaining: 0 });

    const edited = await ledger.update({ id: paid.expenseId!, amount: 3900 });
    expect(edited.adjustedCommitments).toEqual([
      { cashflowId: id, title: "إيجار الشقة", dueDay: today, previousAmount: 4000, amount: 3900 },
    ]);
    const after = (await commitments.detail({ id })).dates.find((d) => d.dueDay === today)!;
    expect(after).toMatchObject({ status: "partial", paid: 3900, remaining: 100 });
    expect(after.settlements).toHaveLength(1);
    expect(after.settlements[0].amount).toBe(3900);
  });

  itWithDatabase("allows changing a repeating commitment's due day after payments are linked while keeping paid months paid", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار الشقة", amount: 4000, startDay: "2026-11-22" });
    await addedAgo(id, 60);
    await commitments.pay({ cashflowId: id, dueDay: "2026-11-22", record: false });
    await commitments.pay({ cashflowId: id, dueDay: "2026-12-22", record: false });

    // Moving due day from the 22nd to the 5th (even when passing an earlier anchor like 2026-11-05) advances to 2027-01-05.
    await commitments.update({ id, startDay: "2026-11-05" });
    const detail = await commitments.detail({ id });
    expect(detail.commitment.startDay).toBe("2027-01-05");
    const firstFour = detail.dates.slice(0, 4).map((d) => [d.dueDay, d.status, d.paid]);
    expect(firstFour).toEqual([
      ["2026-11-22", "paid", 4000],
      ["2026-12-22", "paid", 4000],
      ["2027-01-05", "due", 0],
      ["2027-02-05", "due", 0],
    ]);

    // Fixed plan keeps its total installment count when moved.
    const plan = await commitments.create({ shape: "fixed", kind: "installment", title: "موبايل", amount: 1000, startDay: "2026-11-22", remainingCount: 6, occurrenceCount: 6 });
    await commitments.pay({ cashflowId: plan.id, dueDay: "2026-11-22", record: false });
    await commitments.update({ id: plan.id, startDay: "2026-12-05" });
    const planDetail = await commitments.detail({ id: plan.id });
    expect(planDetail.dates.map((d) => [d.dueDay, d.number, d.total, d.status])).toEqual([
      ["2026-11-22", 1, 6, "paid"],
      ["2026-12-05", 2, 6, "2026-12-05" < today ? "overdue" : "due"],
      ["2027-01-05", 3, 6, "2027-01-05" < today ? "overdue" : "due"],
      ["2027-02-05", 4, 6, "2027-02-05" < today ? "overdue" : "due"],
      ["2027-03-05", 5, 6, "2027-03-05" < today ? "overdue" : "due"],
      ["2027-04-05", 6, 6, "2027-04-05" < today ? "overdue" : "due"],
    ]);
    expect(planDetail.commitment.progress).toMatchObject({ paidCount: 1, totalCount: 6, remainingAmount: 5000 });
  });

  itWithDatabase("keeps startDay and unpaid months intact when renaming after a prior due-day move", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار الشقة", amount: 4000, startDay: "2026-11-22" });
    await addedAgo(id, 60);
    await commitments.pay({ cashflowId: id, dueDay: "2026-11-22", record: false });
    // Move due day from 22nd to 5th -> startDay becomes 2026-12-05.
    await commitments.update({ id, startDay: "2026-12-05" });
    expect((await commitments.detail({ id })).commitment.startDay).toBe("2026-12-05");

    // Leave 2026-12-05 unpaid and pay 2027-01-05, then perform an unrelated rename.
    await commitments.pay({ cashflowId: id, dueDay: "2027-01-05", record: false });
    await commitments.update({ id, title: "إيجار شقة المعادي" });

    const detail = await commitments.detail({ id });
    expect(detail.commitment.title).toBe("إيجار شقة المعادي");
    expect(detail.commitment.startDay).toBe("2026-12-05");
    expect(detail.dates.slice(0, 3).map((d) => [d.dueDay, d.status])).toEqual([
      ["2026-11-22", "paid"],
      ["2026-12-05", "2026-12-05" < today ? "overdue" : "due"],
      ["2027-01-05", "paid"],
    ]);
  });

  itWithDatabase("advances to the next month when moving a monthly due day forward within an already-paid month", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار الشقة", amount: 4000, startDay: "2026-10-05" });
    await addedAgo(id, 90);
    await commitments.pay({ cashflowId: id, dueDay: "2026-10-05", record: false });
    await commitments.pay({ cashflowId: id, dueDay: "2026-11-05", record: false });

    // Moving the due day forward from the 5th to the 22nd must not create a second November due date on 2026-11-22.
    await commitments.update({ id, startDay: "2026-10-22" });
    const detail = await commitments.detail({ id });
    expect(detail.commitment.startDay).toBe("2026-12-22");
    expect(detail.dates.slice(0, 4).map((d) => [d.dueDay, d.status])).toEqual([
      ["2026-10-05", "paid"],
      ["2026-11-05", "paid"],
      ["2026-12-22", "2026-12-22" < today ? "overdue" : "due"],
      ["2027-01-22", "2027-01-22" < today ? "overdue" : "due"],
    ]);
  });

  itWithDatabase("advances across Dec to Jan when moving a monthly due day forward in the sole paid month", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار الشقة", amount: 4000, startDay: "2026-12-05" });
    await addedAgo(id, 40);
    await commitments.pay({ cashflowId: id, dueDay: "2026-12-05", record: false });

    // Moving the due day forward from 2026-12-05 to 2026-12-22 must roll over to January instead of duplicating December.
    await commitments.update({ id, startDay: "2026-12-22" });
    const detail = await commitments.detail({ id });
    expect(detail.commitment.startDay).toBe("2027-01-22");
    expect(detail.dates.slice(0, 3).map((d) => [d.dueDay, d.status])).toEqual([
      ["2026-12-05", "paid"],
      ["2027-01-22", "2027-01-22" < today ? "overdue" : "due"],
      ["2027-02-22", "2027-02-22" < today ? "overdue" : "due"],
    ]);
  });

  itWithDatabase("never asks 'did you pay?' on the due day itself, asks the day after, and re-asks once after «لسه»", async () => {
    const dueToday = await commitments.create({ shape: "recurring", kind: "rent", title: "إيجار اليوم", amount: 4000, startDay: today });
    const dueYesterday = await commitments.create({ shape: "recurring", kind: "bill", title: "فاتورة امبارح", amount: 300, startDay: ago(1) });
    await addedAgo(dueYesterday.id, 5);

    const first = await commitments.questions();
    expect(first.dueChecks.map((d) => d.cashflowId)).toEqual([dueYesterday.id]);
    expect(first.dueChecks.map((d) => d.cashflowId)).not.toContain(dueToday.id);

    // First «لسه» hides it right away.
    const key = `due:${dueYesterday.id}:${ago(1)}`;
    await commitments.answer({ key, answer: "not_yet" });
    expect((await commitments.questions()).dueChecks).toEqual([]);

    // Three days later it asks once more.
    await db.update(commitmentQuestions).set({ answeredAt: new Date(Date.now() - 4 * 86_400_000) }).where(and(
      eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType), eq(commitmentQuestions.dedupeKey, key),
    ));
    expect((await commitments.questions()).dueChecks.map((d) => d.cashflowId)).toEqual([dueYesterday.id]);

    // Second «لسه» silences it for good while keeping it counted as unpaid in position.
    await commitments.answer({ key, answer: "not_yet" });
    await db.update(commitmentQuestions).set({ answeredAt: new Date(Date.now() - 10 * 86_400_000) }).where(and(
      eq(commitmentQuestions.userId, user.userId), eq(commitmentQuestions.userType, user.userType), eq(commitmentQuestions.dedupeKey, key),
    ));
    expect((await commitments.questions()).dueChecks).toEqual([]);
  });

  itWithDatabase("respects the commitments feature off switch across coach procedures and calendar overview", async () => {
    const { id } = await commitments.create({ shape: "recurring", kind: "rent", title: "الإيجار", amount: 4000, startDay: today });
    await db.insert(systemSettings).values({ key: "feature_commitments_free", value: "false" })
      .onDuplicateKeyUpdate({ set: { value: "false" } });
    invalidateSettingsCache();
    try {
      await expect(coach.settle({ cashflowId: id, dueDay: today })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(coach.addCashflow({ kind: "rent", direction: "out", title: "إيجار", amount: 1000, recurrence: "monthly", startDay: today, certainty: "confirmed" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      const overview = await coach.overview();
      expect(overview.schedules).toEqual([]);
      expect(overview.due).toEqual([]);
      expect(overview.settlements).toEqual([]);
      expect(overview.position.duesKnown).toBe(0);
    } finally {
      await db.delete(systemSettings).where(eq(systemSettings.key, "feature_commitments_free"));
      invalidateSettingsCache();
    }
  });

  itWithDatabase("reads scheduled cashflows and settlements only once per coach.overview call, even with varying bills", async () => {
    const rent = await commitments.create({ shape: "recurring", kind: "rent", title: "الإيجار", amount: 4000, startDay: today });
    const bill = await commitments.create({ shape: "recurring", kind: "bill", title: "الكهربا", amount: 300, amountVaries: true, startDay: ago(10) });
    await commitments.pay({ cashflowId: bill.id, dueDay: ago(10), amount: 420, record: false });

    const counts = { schedules: 0, settlements: 0 };
    const origSelect = db.select.bind(db);
    const spy = vi.spyOn(db, "select").mockImplementation(((...args: unknown[]) => {
      const builder = (origSelect as (...a: unknown[]) => { from: (t: unknown) => unknown })(...args);
      const origFrom = builder.from.bind(builder);
      builder.from = ((table: unknown) => {
        if (table === scheduledCashflows) counts.schedules += 1;
        if (table === cashflowSettlements) counts.settlements += 1;
        return origFrom(table);
      }) as typeof builder.from;
      return builder as never;
    }) as typeof db.select);
    try {
      const overview = await coach.overview();
      expect(overview.schedules.map((s) => s.id).sort()).toEqual([rent.id, bill.id].sort());
      expect(counts).toEqual({ schedules: 1, settlements: 1 });
    } finally {
      spy.mockRestore();
    }
  });
});
