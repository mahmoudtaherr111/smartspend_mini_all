/**
 * "ليك وعليك": what each person owes the user, and what the user owes them: one figure per person, whichever screen
 * the debt was entered on. It has two parts:
 *
 * - the loans in the ledger. A loan is a transfer under تحويل/دين/سلفة with a direction: money that went out (lent, or
 *   a debt repaid) raises what the person owes the user, money that came in (borrowed, or a loan repaid to the user)
 *   lowers it. The balance is outgoing minus incoming: positive means they owe the user, negative that the user owes them.
 * - the openings of the debts kept as commitments (`debtOpening`): the part of a debt that no ledger row carries,
 *   because it began before it was recorded. It is never written to the ledger, where borrowed money would count as
 *   income. Repayments of the debt are ledger loans like any other, so what is left of the debt and the person's
 *   balance move together.
 */
import Decimal from "decimal.js";
import { financialMovement, movementOf, type MovementInput, type StoredMovement } from "../../contracts/ledger-movement";
import { and, eq, inArray, isNull, ne, not, sql, type SQL } from "drizzle-orm";
import { db } from "../queries/connection";
import { cashflowSettlements, expenses, scheduledCashflows, userContacts } from "../../db/schema";
import { businessDateKey } from "../lib/app-time";
import { economicKindSql } from "./ledger-semantics";

export const LOAN_CATEGORY = "تحويل";
export const LOAN_SUBCATEGORY = "دين/سلفة";
export const GAM3EYA_SUBCATEGORY = "جمعية";

type Owner = { userId: number; userType: string };
type Reader = Pick<typeof db, "select">;

const own = <T extends { userId: typeof expenses.userId; userType: typeof expenses.userType }>(table: T, user: Owner) =>
  and(eq(table.userId, user.userId), eq(table.userType, user.userType));

export interface Gam3eyaStanding {
  /** Installments paid into the gam3eya. */
  paid: number;
  /** Payouts taken from it. */
  received: number;
  /** Paid minus received: what the gam3eya still holds for the user (negative once they took more). */
  held: number;
  installments: number;
}

/** Pure: what a user put into their gam3eya and what they took out, from its transfers (or sums of them: `entries`). */
export function gam3eyaStanding(rows: Array<{ amount: string | number; direction: string | null; entries?: number }>): Gam3eyaStanding {
  let paid = new Decimal(0);
  let received = new Decimal(0);
  let installments = 0;
  for (const row of rows) {
    const amount = Math.abs(Number(row.amount)) || 0;
    if (row.direction === "outgoing") {
      paid = paid.plus(amount);
      installments += row.entries ?? 1;
    } else if (row.direction === "incoming") {
      received = received.plus(amount);
    }
  }
  return { paid: paid.toNumber(), received: received.toNumber(), held: paid.minus(received).toDecimalPlaces(2).toNumber(), installments };
}

/** The user's gam3eya standing across all its recorded payments and payouts. */
export async function getGam3eyaStanding(userId: number, userType: string): Promise<Gam3eyaStanding> {
  return gam3eyaStanding(await gam3eyaSums(db, { userId, userType }));
}

const directionOf = (movement: string | null) => movement === "in" ? "incoming" : movement === "out" ? "outgoing" : null;

const isLoanSql = economicKindSql("loan", LOAN_CATEGORY, LOAN_SUBCATEGORY);
const isGam3eyaSql = economicKindSql("gam3eya", LOAN_CATEGORY, GAM3EYA_SUBCATEGORY);

/** The personal, confirmed entries of one kind: a range of `expenses_owner_movement_idx`, however long the history is. */
const personalOf = (user: Owner, kind: SQL) => and(own(expenses, user), kind, isNull(expenses.businessId), eq(expenses.status, "confirmed"));

/** What a set of entries adds up to. */
const sums = { amount: sql<string>`SUM(ABS(${expenses.amount}))`, entries: sql<number>`COUNT(*)`.mapWith(Number) };

async function gam3eyaSums(reader: Reader, user: Owner) {
  const rows = await reader.select({ movement: expenses.movement, ...sums }).from(expenses).where(personalOf(user, isGam3eyaSql)).groupBy(expenses.movement);
  return rows.map(({ movement, ...row }) => ({ ...row, direction: directionOf(movement) }));
}

export interface LoanRow {
  id?: number;
  unlinkedKey?: string;
  amount: string | number;
  contactId: number | null;
  contactName: string | null;
  description: string | null;
  direction: string | null;
  /** When it happened; the latest one's time for a sum. */
  date: Date;
  /** How many entries this row sums; one when left out. */
  entries?: number;
}

export interface DebtBalance {
  /** The contact's id, or null when the loan names nobody the app knows. */
  contactId: number | null;
  name: string;
  /** Positive: the person owes the user. Negative: the user owes the person. */
  balance: number;
  lent: number;
  received: number;
  lastDate: Date;
  count: number;
  /** The part of the balance that comes from debts kept as commitments and not from ledger entries, signed as `balance`. */
  fromCommitments?: number;
  /** For an unlinked loan (`contactId === null`), the transaction's note so the user can tell which loan it is. */
  note?: string;
  /** For a single unlinked loan (`contactId === null && count === 1`), its expense id so the app can open it directly. */
  expenseId?: number;
}

/** A debt kept as a commitment, with what was paid of it. Amounts are magnitudes. */
export interface DebtCommitment {
  contactId: number;
  contactName: string | null;
  /** in: the person owes the user; out: the user owes them. */
  direction: "in" | "out";
  /** The debt in all; null when only its payments are known (a repeating repayment with no total). */
  total: Decimal | null;
  /** What the ledger's loans already held of it when it was added (`opening_recorded`). */
  recorded: Decimal;
  /** Repaid by ledger entries linked to it, and repaid off the records. */
  linked: Decimal;
  declared: Decimal;
  ended: boolean;
  since: Date;
}

/** What a debt is in all, from the fields its shape has; null when they do not say. */
export function plannedDebtTotal(row: { totalAmount?: string | number | null; amount?: string | number | null; recurrence?: string | null; occurrenceCount?: number | null }): Decimal | null {
  if (row.totalAmount != null) return new Decimal(row.totalAmount);
  if (row.amount == null) return null;
  if (row.recurrence === "once") return new Decimal(row.amount);
  return row.occurrenceCount != null ? new Decimal(row.amount).times(row.occurrenceCount) : null;
}

/**
 * What a debt adds to the balance beside the ledger: its total, less what the ledger already held of it and what was
 * repaid off the records. Repayments in the ledger are not taken off here, the ledger does that. A stopped debt asks
 * for nothing more, so what was still open of that part goes too. Null when the total is unknown.
 */
export function debtOpening(debt: DebtCommitment): Decimal | null {
  if (!debt.total) return null;
  const beside = debt.total.minus(debt.recorded).minus(debt.declared);
  if (!debt.ended) return beside;
  const left = debt.total.minus(debt.linked).minus(debt.declared);
  return beside.minus(Decimal.max(0, Decimal.min(left, beside)));
}

/** Pure: per-person balances from loan rows and debt commitments, settled ones (balance 0) left out. */
export function debtBalances(rows: LoanRow[], debts: DebtCommitment[] = []): DebtBalance[] {
  const byPerson = new Map<string, DebtBalance>();
  for (const row of rows) {
    const direction = row.direction === "incoming" ? "incoming" : row.direction === "outgoing" ? "outgoing" : null;
    if (!direction) continue;
    const name = row.contactName?.trim() || "من غير اسم";
    const key = row.contactId ? `c:${row.contactId}` : row.unlinkedKey ? `u:${row.unlinkedKey}` : `n:${name}`;
    const amount = Math.abs(Number(row.amount)) || 0;
    const isNew = !byPerson.has(key);
    const entry = byPerson.get(key) ?? {
      contactId: row.contactId,
      name,
      balance: 0,
      lent: 0,
      received: 0,
      lastDate: row.date,
      count: 0,
    };
    if (direction === "outgoing") entry.lent = new Decimal(entry.lent).plus(amount).toNumber();
    else entry.received = new Decimal(entry.received).plus(amount).toNumber();
    entry.balance = new Decimal(entry.lent).minus(entry.received).toDecimalPlaces(2).toNumber();
    const isNewer = row.date >= entry.lastDate;
    if (row.date > entry.lastDate) entry.lastDate = row.date;
    entry.count += row.entries ?? 1;
    if (row.contactId === null) {
      const desc = row.description?.trim();
      if (desc && (isNew || isNewer || !entry.note)) entry.note = desc;
      if (isNew && typeof row.id === "number" && row.id > 0) entry.expenseId = row.id;
      else if (entry.count > 1) delete entry.expenseId;
    }
    byPerson.set(key, entry);
  }
  /** Adds an amount no ledger row carries to a person: what they owe the user when positive, what they are owed when not. */
  const add = (debt: DebtCommitment, signed: Decimal) => {
    if (signed.isZero()) return;
    const key = `c:${debt.contactId}`;
    const entry = byPerson.get(key) ?? {
      contactId: debt.contactId, name: debt.contactName?.trim() || "من غير اسم", balance: 0, lent: 0, received: 0, lastDate: debt.since, count: 0,
    };
    if (signed.gt(0)) entry.lent = new Decimal(entry.lent).plus(signed).toNumber();
    else entry.received = new Decimal(entry.received).minus(signed).toNumber();
    entry.balance = new Decimal(entry.lent).minus(entry.received).toDecimalPlaces(2).toNumber();
    entry.fromCommitments = new Decimal(entry.fromCommitments ?? 0).plus(signed).toDecimalPlaces(2).toNumber();
    if (debt.since > entry.lastDate) entry.lastDate = debt.since;
    byPerson.set(key, entry);
  };
  for (const debt of debts) {
    const opening = debtOpening(debt);
    if (opening) add(debt, debt.direction === "in" ? opening : opening.negated());
  }
  // A debt whose total nobody gave: its repayments pay it down, they never turn the person into the debtor.
  for (const debt of debts) {
    if (debt.total) continue;
    const balance = new Decimal(byPerson.get(`c:${debt.contactId}`)?.balance ?? 0);
    const turned = debt.direction === "in" ? balance.negated() : balance;
    if (turned.gt(0)) add(debt, Decimal.min(turned, debt.linked).times(debt.direction === "in" ? 1 : -1));
  }
  return [...byPerson.values()]
    .filter((entry) => entry.balance !== 0)
    .sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));
}

/** Whether a personal, confirmed ledger row is a loan that moved this way. */
export function isLoanRow(row: StoredMovement & MovementInput & { status?: string | null; businessId?: number | null }, direction: "incoming" | "outgoing"): boolean {
  if (row.businessId != null || (row.status != null && row.status !== "confirmed")) return false;
  const financial = financialMovement(row);
  const loan = financial ? financial.kind === "loan" : row.category === LOAN_CATEGORY && row.subCategory === LOAN_SUBCATEGORY;
  return loan && movementOf(row) === (direction === "incoming" ? "in" : "out");
}

/**
 * The debts with people the user keeps as commitments, stopped ones included (their payments stay in the ledger), and
 * the ledger rows that belong to one: a payment linked to a debt, or the loan it began with, is that person's even when
 * the entry names nobody.
 */
async function loadDebts(user: Owner, reader: Reader, exceptId?: number): Promise<{ debts: DebtCommitment[]; personOf: Map<number, { id: number; name: string | null }> }> {
  const rows = await reader.select({ debt: scheduledCashflows, contactName: userContacts.name }).from(scheduledCashflows)
    .innerJoin(userContacts, and(eq(userContacts.id, scheduledCashflows.contactId), own(userContacts as never, user)))
    .where(and(own(scheduledCashflows as never, user), eq(scheduledCashflows.kind, "debt"), isNull(scheduledCashflows.businessId),
      ...(exceptId ? [ne(scheduledCashflows.id, exceptId)] : [])));
  const personOf = new Map<number, { id: number; name: string | null }>();
  if (!rows.length) return { debts: [], personOf };
  const paid = await reader.select({ cashflowId: cashflowSettlements.cashflowId, expenseId: cashflowSettlements.expenseId, amount: cashflowSettlements.amount })
    .from(cashflowSettlements).where(and(own(cashflowSettlements as never, user), inArray(cashflowSettlements.cashflowId, rows.map(({ debt }) => debt.id))));
  const debts = rows.map(({ debt, contactName }): DebtCommitment => {
    const person = { id: debt.contactId!, name: contactName };
    const mine = paid.filter((item) => item.cashflowId === debt.id);
    for (const item of mine) if (item.expenseId) personOf.set(item.expenseId, person);
    if (debt.originExpenseId) personOf.set(debt.originExpenseId, person);
    const sum = (list: typeof mine) => list.reduce((total, item) => total.plus(item.amount), new Decimal(0));
    return {
      contactId: debt.contactId!, contactName, direction: debt.direction === "in" ? "in" : "out", total: plannedDebtTotal(debt),
      recorded: new Decimal(debt.openingRecorded), linked: sum(mine.filter((item) => item.expenseId)), declared: sum(mine.filter((item) => !item.expenseId)),
      ended: debt.status === "ended", since: debt.createdAt,
    };
  });
  return { debts, personOf };
}

/** A repayment in the ledger, with what of it is linked to nothing yet. */
export interface Repayment {
  id: number;
  amount: Decimal;
}

type LedgerRow = typeof expenses.$inferSelect;

/** The personal, confirmed loans with one person, oldest first. */
async function loansWith(reader: Reader, user: Owner, contactId: number): Promise<LedgerRow[]> {
  const rows = await reader.select().from(expenses).where(and(
    personalOf(user, isLoanSql), eq(expenses.contactId, contactId),
  )).orderBy(expenses.date, expenses.id);
  return rows.filter((row) => isLoanRow(row, "incoming") || isLoanRow(row, "outgoing"));
}

/** Money that moved to repay a debt of this direction with this person from `day` on, as far as no commitment took it. */
export async function repaymentsOf(reader: Reader, user: Owner, debt: { contactId: number; direction: "in" | "out" }, day: string, loans?: LedgerRow[]): Promise<Repayment[]> {
  const rows = (loans ?? await loansWith(reader, user, debt.contactId))
    .filter((row) => isLoanRow(row, debt.direction === "in" ? "incoming" : "outgoing") && businessDateKey(row.date) >= day);
  if (!rows.length) return [];
  const used = await reader.select({ expenseId: cashflowSettlements.expenseId, amount: cashflowSettlements.amount }).from(cashflowSettlements)
    .where(and(own(cashflowSettlements as never, user), inArray(cashflowSettlements.expenseId, rows.map((row) => row.id))));
  return rows.map((row) => ({
    id: row.id,
    amount: used.filter((item) => item.expenseId === row.id).reduce((left, item) => left.minus(item.amount), new Decimal(row.amount).abs()),
  })).filter((item) => item.amount.gt(0));
}

/**
 * How much of a debt being added the ledger already holds, so the person's balance counts it once: all of it when the
 * person's open balance is exactly the debt (or what is left of it), when a loan entry is exactly its amount, or when
 * their loans add up to it; otherwise none, and the debt is on top of what is recorded. When less than the debt is open,
 * the `repayments` since that loan are the debt's own. `originExpenseId` names the entry the debt was made from.
 * `ownId`: the debt is saved already, and is left out of what is open.
 */
export async function openingInLedger(reader: Reader, user: Owner, debt: {
  contactId: number; direction: "in" | "out"; total: Decimal | null; paidSoFar: number; originExpenseId: number | null;
}, ownId?: number): Promise<{ recorded: Decimal; originExpenseId: number | null; repayments: Repayment[] }> {
  const none = { recorded: new Decimal(0), originExpenseId: debt.originExpenseId, repayments: [] };
  if (!debt.total) return none;
  const total = debt.total;
  const began = debt.direction === "in" ? "outgoing" : "incoming";
  const { balances } = await getDebtAndGam3eyaStanding(user.userId, user.userType, reader, ownId);
  const balance = new Decimal(balances.find((item) => item.contactId === debt.contactId)?.balance ?? 0);
  // What the other debts kept with this person already account for is theirs: two equal debts are two.
  const { debts } = await loadDebts(user, reader, ownId);
  const accounted = debts.filter((item) => item.contactId === debt.contactId && !item.ended && item.total)
    .map((item) => Decimal.max(0, item.total!.minus(item.linked).minus(item.declared)).times(item.direction === "in" ? 1 : -1))
    .reduce((sum, value) => sum.plus(value), new Decimal(0));
  const loose = balance.minus(accounted);
  const open = debt.direction === "in" ? loose : loose.negated();
  const loans = await loansWith(reader, user, debt.contactId);
  const repaidSince = (row: LedgerRow) => (open.lt(total) ? repaymentsOf(reader, user, debt, businessDateKey(row.date), loans) : Promise.resolve([]));
  if (debt.originExpenseId) {
    const [origin] = await reader.select().from(expenses).where(and(own(expenses, user), eq(expenses.id, debt.originExpenseId))).limit(1);
    if (!origin || !isLoanRow(origin, began)) return none;
    return { recorded: Decimal.min(total, new Decimal(origin.amount).abs()), originExpenseId: origin.id, repayments: await repaidSince(origin) };
  }
  const left = total.minus(debt.paidSoFar);
  if (open.lte(0)) return none;
  if (open.eq(total)) return { recorded: total, originExpenseId: null, repayments: [] };
  const taken = await reader.select({ id: scheduledCashflows.originExpenseId }).from(scheduledCashflows)
    .where(and(own(scheduledCashflows as never, user), eq(scheduledCashflows.kind, "debt")));
  const free = loans.filter((row) => isLoanRow(row, began) && !taken.some((item) => item.id === row.id));
  const entry = free.filter((row) => total.eq(new Decimal(row.amount).abs())).at(-1);
  const together = free.reduce((sum, row) => sum.plus(new Decimal(row.amount).abs()), new Decimal(0)).eq(total);
  const first = entry ?? (together && open.lt(total) ? free[0] : undefined);
  const repayments = first ? await repaidSince(first) : [];
  // What the person says was repaid explains the open balance better than the entries do.
  if (open.eq(left) && !repayments.reduce((sum, item) => sum.plus(item.amount), new Decimal(0)).eq(debt.paidSoFar)) {
    return { recorded: left, originExpenseId: null, repayments: [] };
  }
  return first ? { recorded: total, originExpenseId: entry?.id ?? null, repayments } : open.eq(left) ? { recorded: left, originExpenseId: null, repayments: [] } : none;
}

/**
 * Every open person balance and the gam3eya standing, from the loans and gam3eyas in `expenses` and the debts kept as
 * commitments. The entries of each person are summed by MySQL, all of them; a loan that names nobody is read on its
 * own, since it is shown on its own.
 */
export async function getDebtAndGam3eyaStanding(
  userId: number,
  userType: string,
  reader: Reader = db,
  /** A debt left out, to see what the rest holds. */
  exceptDebtId?: number,
): Promise<{ balances: DebtBalance[]; gam3eya: Gam3eyaStanding }> {
  const user = { userId, userType };
  const { debts, personOf } = await loadDebts(user, reader, exceptDebtId);
  const loans = personalOf(user, isLoanSql);
  const named = await reader
    .select({ contactId: expenses.contactId, contactName: userContacts.name, movement: expenses.movement, date: sql<Date>`MAX(${expenses.date})`.mapWith(expenses.date), ...sums })
    .from(expenses)
    .leftJoin(userContacts, and(eq(userContacts.id, expenses.contactId), own(userContacts as never, user)))
    .where(and(loans, not(isNull(expenses.contactId))))
    .groupBy(expenses.contactId, userContacts.name, expenses.movement);
  const unnamed = await reader
    .select({ id: expenses.id, amount: expenses.amount, movement: expenses.movement, description: expenses.description, parsedMetadata: expenses.parsedMetadata, date: expenses.date })
    .from(expenses)
    .where(and(loans, isNull(expenses.contactId)))
    .orderBy(expenses.date, expenses.id);

  const loanRows: LoanRow[] = [
    ...named.map(({ movement, ...row }) => ({ ...row, description: null, direction: directionOf(movement) })),
    ...unnamed.map((row) => {
      const details = (row.parsedMetadata as { capture?: { details?: { identityKind?: string; memoryKey?: string } } } | null)?.capture?.details;
      const person = personOf.get(row.id);
      return {
        id: row.id,
        amount: row.amount,
        contactId: person?.id ?? null,
        contactName: person?.name ?? null,
        description: row.description,
        direction: directionOf(row.movement),
        date: row.date,
        unlinkedKey:
          details?.identityKind === "phone" && /^p:[a-f0-9]{64}$/.test(details.memoryKey ?? "")
            ? details.memoryKey
            : `row:${row.id}`,
      };
    }),
  ];
  return { balances: debtBalances(loanRows, debts), gam3eya: gam3eyaStanding(await gam3eyaSums(reader, user)) };
}

/** Every open person balance (`getDebtAndGam3eyaStanding`). */
export async function listDebtBalances(userId: number, userType: string): Promise<DebtBalance[]> {
  return (await getDebtAndGam3eyaStanding(userId, userType)).balances;
}
