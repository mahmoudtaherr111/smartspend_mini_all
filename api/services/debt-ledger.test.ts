import { describe, expect, it } from "vitest";
import Decimal from "decimal.js";
import { debtBalances, plannedDebtTotal, type DebtCommitment, type LoanRow } from "./debt-ledger";

const row = (amount: number, direction: string, name: string, day = 1): LoanRow => ({
  amount, direction, contactId: null, contactName: name, description: null, date: new Date(Date.UTC(2026, 8, day)),
});

describe("ليك وعليك", () => {
  it("nets what went out against what came back, per person", () => {
    const balances = debtBalances([
      row(500, "outgoing", "احمد"), // سلفت احمد 500
      row(200, "incoming", "احمد", 5), // احمد رجعلي 200
      row(1000, "incoming", "خالي"), // استلفت من خالي 1000
      row(400, "outgoing", "خالي", 7), // رجعت لخالي 400
    ]);
    expect(balances.map((b) => [b.name, b.balance])).toEqual([["خالي", -600], ["احمد", 300]]);
  });

  it("leaves settled people and rows without a direction out", () => {
    expect(debtBalances([row(300, "outgoing", "محمد"), row(300, "incoming", "محمد"), row(50, "", "سارة")])).toEqual([]);
  });

  it("keeps fractional pounds exact in the displayed loan totals", () => {
    expect(debtBalances([row(0.1, "outgoing", "خالد"), row(0.2, "outgoing", "خالد")])[0]).toMatchObject({ lent: 0.3, balance: 0.3 });
  });

  it("carries the note and expense id on a single unlinked loan, and omits them for named contacts", () => {
    const balances = debtBalances([
      {
        id: 42,
        unlinkedKey: "row:42",
        amount: 680,
        contactId: null,
        contactName: null,
        description: "سلفت أحمد",
        direction: "outgoing",
        date: new Date(Date.UTC(2026, 11, 17)),
      },
      {
        id: 50,
        amount: 300,
        contactId: 7,
        contactName: "طه",
        description: "سلفة لطه",
        direction: "outgoing",
        date: new Date(Date.UTC(2026, 11, 17)),
      },
    ]);
    expect(balances[0]).toMatchObject({
      contactId: null,
      name: "من غير اسم",
      balance: 680,
      note: "سلفت أحمد",
      expenseId: 42,
    });
    expect(balances[1].note).toBeUndefined();
    expect(balances[1].expenseId).toBeUndefined();
  });

  it("drops expenseId when multiple unlinked rows share one balance key", () => {
    const balances = debtBalances([
      {
        id: 42,
        unlinkedKey: "p:hash",
        amount: 400,
        contactId: null,
        contactName: null,
        description: "سلفة أولى",
        direction: "outgoing",
        date: new Date(Date.UTC(2026, 11, 10)),
      },
      {
        id: 43,
        unlinkedKey: "p:hash",
        amount: 280,
        contactId: null,
        contactName: null,
        description: "سلفة تانية",
        direction: "outgoing",
        date: new Date(Date.UTC(2026, 11, 17)),
      },
    ]);
    expect(balances[0]).toMatchObject({ balance: 680, count: 2, note: "سلفة تانية" });
    expect(balances[0].expenseId).toBeUndefined();
  });
});

describe("the gam3eya", () => {
  it("counts installments paid in and payouts taken out", async () => {
    const { gam3eyaStanding } = await import("./debt-ledger");
    expect(gam3eyaStanding([
      { amount: 1000, direction: "outgoing" },
      { amount: 1000, direction: "outgoing" },
      { amount: 10000, direction: "incoming" },
    ])).toEqual({ paid: 2000, received: 10000, held: -8000, installments: 2 });
  });
  it("keeps piastres exact in the gam3eya's paid and held figures", async () => {
    const { gam3eyaStanding } = await import("./debt-ledger");
    expect(gam3eyaStanding([{ amount: 0.1, direction: "outgoing" }, { amount: 0.2, direction: "outgoing" }])).toMatchObject({ paid: 0.3, held: 0.3 });
  });
});

describe("debts kept as commitments", () => {
  const since = new Date("2026-12-01T10:00:00Z");
  const debt = (over: Partial<DebtCommitment> = {}): DebtCommitment => ({
    contactId: 7, contactName: "أحمد", direction: "out", total: new Decimal(6000), recorded: new Decimal(0), linked: new Decimal(0),
    declared: new Decimal(0), ended: false, since, ...over,
  });
  const loan = (amount: number, direction: "incoming" | "outgoing"): LoanRow =>
    ({ amount, direction, contactId: 7, contactName: "أحمد", description: null, date: since });
  const balance = (rows: LoanRow[], debts: DebtCommitment[]) => debtBalances(rows, debts)[0]?.balance ?? 0;

  it("adds what no ledger row carries, and the ledger's repayments bring it down", () => {
    expect(balance([], [debt()])).toBe(-6000);
    expect(balance([loan(2000, "outgoing")], [debt({ linked: new Decimal(2000) })])).toBe(-4000);
    expect(balance([], [debt({ direction: "in", declared: new Decimal(1000) })])).toBe(5000);
    expect(debtBalances([], [debt()])[0]).toMatchObject({ fromCommitments: -6000, name: "أحمد", contactId: 7 });
  });

  it("counts a loan the ledger already holds once, and only the part it holds", () => {
    expect(balance([loan(6000, "incoming")], [debt({ recorded: new Decimal(6000) })])).toBe(-6000);
    expect(balance([loan(1000, "incoming")], [debt({ recorded: new Decimal(1000) })])).toBe(-6000);
  });

  it("asks for nothing more once the debt is stopped, and never makes the person the debtor", () => {
    expect(balance([loan(2000, "outgoing")], [debt({ ended: true, linked: new Decimal(2000) })])).toBe(0);
    expect(balance([loan(500, "outgoing")], [debt({ total: null, linked: new Decimal(500) })])).toBe(0);
    // A loan recorded in the ledger stays owed when only its plan is stopped.
    expect(balance([loan(6000, "incoming")], [debt({ ended: true, recorded: new Decimal(6000) })])).toBe(-6000);
    expect(balance([loan(4000, "incoming")], [debt({ ended: true, recorded: new Decimal(4000), declared: new Decimal(2000) })])).toBe(-4000);
    expect(balance([loan(6000, "incoming")], [debt({ ended: true, recorded: new Decimal(6000), declared: new Decimal(1000) })])).toBe(-5000);
  });

  it("reads the total from the fields a debt has", () => {
    expect(plannedDebtTotal({ totalAmount: "6000.00", amount: "1000.00", occurrenceCount: 6 })!.toNumber()).toBe(6000);
    expect(plannedDebtTotal({ amount: "800.00", recurrence: "once" })!.toNumber()).toBe(800);
    expect(plannedDebtTotal({ amount: "800.00", recurrence: "monthly" })).toBeNull();
  });
});
