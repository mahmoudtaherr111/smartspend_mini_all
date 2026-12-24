import { describe, expect, it } from "vitest";
import { countsInTotals, financialBucket, movementColumns, movementOf, normalizeFinancialMovement, type MovementInput } from "../contracts/ledger-movement";
import { kindForPurpose } from "../contracts/taxonomy";
describe("the shared cashflow ledger", () => {
  it.each([
    ["دين/سلفة", "outgoing", "expense", "loan", true], ["دين/سلفة", "incoming", "income", "loan", true],
    ["جمعية", "outgoing", "expense", "gam3eya", true], ["جمعية", "incoming", "income", "gam3eya", true],
    ["سحب ATM", "outgoing", "expense", "cash_transfer", false], ["كاش", "incoming", "income", "cash_transfer", false],
    ["بين حساباتي", "outgoing", "expense", "own_transfer", false], ["بين حساباتي", "incoming", "income", "own_transfer", false],
    ["تحويل بنكي", "outgoing", "expense", "personal_transfer", true],
  ] as const)("normalizes %s / %s without mixing direction and spending", (subCategory, direction, type, kind, counted) => {
    const input: MovementInput = { type: "transfer", amount: 1000, category: "تحويل", subCategory, direction };
    const result = normalizeFinancialMovement(input)!;
    expect(result).toMatchObject({ type, financial: { kind, excluded: !counted } });
    const row = { type: result.type, amount: 1000, ...movementColumns({ ...input, type: result.type }, result.financial) };
    expect(countsInTotals(row)).toBe(counted);
    expect(movementOf(row)).toBe(direction === "incoming" ? "in" : "out");
  });
  it("keeps rent as spending and a salary as income", () => {
    const salary = { type: "income", amount: 10000, movementKind: "income", movement: "in" }, rent = { type: "expense", amount: 5000, movementKind: "spending", movement: "out" };
    expect(countsInTotals(salary) && countsInTotals(rent)).toBe(true);
    expect(Number(salary.amount) - Number(rent.amount)).toBe(5000);
  });
  it("does not guess unknown legacy directions", () => {
    for (const type of ["transfer", "investment", "unknown"]) expect(normalizeFinancialMovement({ type, amount: 1000 })).toBeNull();
    expect(normalizeFinancialMovement({ type: "unknown", direction: "outgoing", amount: 1000 })).toBeNull();
  });
  it("refuses explicitly contradictory financial kinds", () => {
    expect(normalizeFinancialMovement({ type: "expense", amount: 100 }, "income")).toBeNull();
    expect(normalizeFinancialMovement({ type: "expense", amount: 100 }, "refund")).toBeNull();
    expect(normalizeFinancialMovement({ type: "income", amount: 100 }, "spending")).toBeNull();
  });
  it("keeps a refund as negative spending, with an incoming movement", () => {
    const row = { type: "expense", amount: -450 };
    expect(normalizeFinancialMovement(row)).toMatchObject({ type: "expense", financial: { kind: "refund", movement: "in" } });
    expect(financialBucket({ type: "expense", ...movementColumns(row, null) })).toBe("expense");
    expect(normalizeFinancialMovement({ type: "expense", amount: 450, direction: "incoming" })).toMatchObject({ type: "expense", financial: { kind: "refund", movement: "in" } });
  });
  it("does not let mutable category text overwrite the financial nature", () => {
    const row = { type: "expense", amount: 1000, category: "أكل", movementKind: "own_transfer", movement: "out" };
    expect(countsInTotals(row)).toBe(false);
    expect(financialBucket(row)).toBe("transfer");
    expect(normalizeFinancialMovement(row)?.financial.kind).toBe("own_transfer");
  });
  it("counts a loan, and reads a kind it does not know as none", () => {
    expect(countsInTotals({ type: "expense", movementKind: "loan", movement: "out" })).toBe(true);
    expect(countsInTotals({ type: "expense", movementKind: "invented", movement: "out" })).toBe(true);
  });
  it("stores a row's kind, direction and other account, and only its direction when the kind is not known", () => {
    expect(movementColumns({ type: "expense", amount: 5 }, { kind: "cash_transfer", movement: "out", excluded: true, counterWalletId: 7 }))
      .toEqual({ movementKind: "cash_transfer", movement: "out", counterWalletId: 7 });
    expect(movementColumns({ type: "expense", amount: -5 }, null)).toEqual({ movementKind: null, movement: "in", counterWalletId: null });
    expect(movementColumns({ type: "transfer", amount: 5, direction: "outgoing" }, null)).toMatchObject({ movementKind: null, movement: "out" });
    expect(movementColumns({ type: "transfer", amount: 5 }, null)).toMatchObject({ movement: null });
  });
});

describe("the kind a chosen purpose gives a row (kindForPurpose)", () => {
  it.each([
    // A bank transfer read as "to a person", filed by the person under groceries, is spending.
    ["groceries", "bakery", "personal_transfer", "out", "spending"],
    // The same money back from a shop under a spending purpose is a refund, never income.
    ["groceries", "bakery", "personal_transfer", "in", "refund"],
    ["groceries", "bakery", "refund", "in", "refund"],
    // Transfer purposes name their kind whatever was sent.
    ["own_money", "card_payment", "personal_transfer", "out", "card_payment"],
    ["own_money", "cash", "spending", "out", "cash_transfer"],
    ["own_money", "between_accounts", "spending", "out", "own_transfer"],
    ["people_transfer", "other", "spending", "out", "personal_transfer"],
    ["debts", "other", "spending", "out", "loan"],
    // Income on money that came in; none fits money that went out.
    ["salary", "base", "personal_transfer", "in", "income"],
    ["salary", "base", "spending", "out", undefined],
  ] as const)("%s/%s on a %s row moving %s becomes %s", (category, sub, kind, movement, expected) => {
    expect(kindForPurpose(category, sub, kind, movement)).toBe(expected);
  });

  it("keeps an allowed kind and refuses an unknown purpose", () => {
    expect(kindForPurpose("groceries", "bakery", "spending", "out")).toBe("spending");
    expect(kindForPurpose("groceries", "not_a_sub", "spending", "out")).toBeUndefined();
    expect(kindForPurpose("nope", "other", "spending", "out")).toBeUndefined();
  });
});
