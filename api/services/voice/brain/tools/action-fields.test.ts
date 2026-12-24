import { describe, expect, it } from "vitest";
import { missingFieldHints, runtimeFields, walletProvider } from "./action-fields";

describe("runtimeFields", () => {
  it("maps a goal's title, amount and end day to the runtime's keys, and lists the amount to check", () => {
    expect(runtimeFields("goal_create", { title: "عربية", amount: 300_000, end_day: "2027-12-01" })).toEqual({
      payload: { title: "عربية", targetAmount: 300_000, targetDate: "2027-12-01" },
      amounts: [300_000],
    });
  });

  it("takes a goal change by goal_id, keeps only a known status, and drops a malformed day", () => {
    expect(runtimeFields("goal_update", { goal_id: 12, status: "completed", end_day: "next month" })).toEqual({
      payload: { goalId: 12, status: "completed" },
      amounts: [],
    });
    expect(runtimeFields("goal_update", { goal_id: 12, status: "paused" })?.payload).toEqual({ goalId: 12 });
  });

  it("names a budget after its category when no title is given, and reads limit as the monthly limit", () => {
    expect(runtimeFields("budget_create", { category: "مواصلات", limit: 1_500 })).toEqual({
      payload: { title: "ميزانية مواصلات", category: "مواصلات", monthlyLimit: 1_500 },
      amounts: [1_500],
    });
  });

  it("files a credit card's debt as owed and names what a new account is", () => {
    expect(runtimeFields("wallet_create", { title: "فيزا كريدت", owed: 3_000 })).toEqual({
      payload: { name: "فيزا كريدت", provider: "Visa", balanceKind: "credit", owed: "3000" },
      amounts: [3_000],
    });
    // A debt or a limit says what a new account is, whatever its name.
    expect(runtimeFields("wallet_create", { title: "Visa", owed: 3_000 })?.payload).toEqual({ name: "Visa", provider: "Visa", balanceKind: "credit", owed: "3000" });
    expect(runtimeFields("wallet_create", { title: "Visa", credit_limit: 20_000 })?.payload).toMatchObject({ balanceKind: "credit", creditLimit: "20000" });
    expect(runtimeFields("wallet_create", { title: "فودافون كاش", owed: 300 })?.payload).not.toHaveProperty("balanceKind");
    expect(runtimeFields("wallet_update", { wallet_id: 4, account_kind: "credit", amount: -3_000 })?.payload).toEqual({ walletId: 4, balanceKind: "credit", owed: "3000" });
    expect(runtimeFields("wallet_update", { wallet_id: 4, owed: 0 })?.payload).toEqual({ walletId: 4, owed: "0" });
    expect(runtimeFields("wallet_create", { title: "كاش", amount: 700 })?.payload).toEqual({ name: "كاش", provider: "Cash", balanceKind: "cash", balance: "700" });
    // «فودافون كاش» is a mobile wallet, not the money in the pocket.
    expect(runtimeFields("wallet_create", { title: "فودافون كاش" })?.payload).toEqual({ name: "فودافون كاش", provider: "VodafoneCash" });
  });

  it("makes a wallet the app can show: a known provider, four digits and a balance as text", () => {
    expect(runtimeFields("wallet_create", { title: "فودافون كاش", amount: 1_250.5, last_four: "١٢٣٤" })).toEqual({
      payload: { name: "فودافون كاش", provider: "VodafoneCash", lastFourDigits: "1234", balance: "1250.5" },
      amounts: [1_250.5],
    });
    // An unknown kind of wallet is still made, as the app's generic one.
    expect(runtimeFields("wallet_create", { title: "الحصالة" })?.payload).toEqual({ name: "الحصالة", provider: "other" });
  });

  it("still accepts the runtime's own keys", () => {
    expect(runtimeFields("budget_create", { category: "أكل", monthlyLimit: 2_000 })?.payload).toEqual({
      title: "ميزانية أكل",
      category: "أكل",
      monthlyLimit: 2_000,
    });
    expect(runtimeFields("recategorize", { expenseId: 9, category: "مواصلات" })?.payload).toEqual({ expenseId: 9, category: "مواصلات" });
  });

  it("returns an empty payload for fields it cannot use, so the call falls back to the user's words", () => {
    expect(runtimeFields("wallet_update", { cashflow_id: 3 })?.payload).toEqual({});
    expect(runtimeFields("plan_save", {})).toBeNull();
  });
});

describe("walletProvider", () => {
  it("knows the Egyptian wallets and banks by their spoken names", () => {
    expect(walletProvider("انستا باي")).toBe("InstaPay");
    expect(walletProvider(undefined, "حساب البنك الأهلي")).toBe("NBE");
    expect(walletProvider("الكاش اللي معايا")).toBeUndefined();
  });
});

describe("missingFieldHints", () => {
  it("says where a refused id comes from", () => {
    expect(missingFieldHints({ issues: [{ path: ["walletId"] }, { path: ["balance"] }] })).toEqual([
      "wallet_id من money_query balance",
      "balance",
    ]);
    expect(missingFieldHints(new Error("x"))).toEqual([]);
  });
});
