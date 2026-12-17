import { describe, it, expect, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import { clarifiedItemDate, expenseRouter, namedPersonOf, reviewCorrection, reviewedFiling } from "./expense-router";
import { expandArabicSearchVariants } from "./lib/unified-normalizer";
import { db } from "./queries/connection";
import { expenses } from "../db/schema";

/** A Drizzle query builder is a chain of methods returning itself; the test only needs the calls it makes. */
type QueryChain = Record<string, ReturnType<typeof vi.fn>>;

const { dbMock } = vi.hoisted(() => {
  const rows = [{ id: 1, amount: "100" }];
  const countRows = [{ count: 1 }];
  const mock = {
    select: vi.fn((fields?: Record<string, unknown>) => {
      const isCountQuery = Boolean(fields?.count);
      const resultRows = fields?.entry ? rows.map((entry) => ({ entry, fee: null })) : rows;
      const chain: QueryChain = {
        from: vi.fn(() => chain),
        leftJoin: vi.fn(() => chain),
        where: vi.fn(() => (isCountQuery ? Promise.resolve(countRows) : chain)),
        orderBy: vi.fn(() => chain),
        limit: vi.fn(() => chain),
        offset: vi.fn(() => Promise.resolve(resultRows)),
      };
      return chain;
    }),
    insert: vi.fn().mockReturnThis(),
    values: vi.fn().mockReturnThis(),
    update: vi.fn().mockReturnThis(),
    set: vi.fn().mockReturnThis(),
    delete: vi.fn().mockReturnThis(),
  };

  return { dbMock: mock };
});

vi.mock("./queries/connection", () => ({
  db: dbMock,
  getDb: () => dbMock,
}));

describe("Expense Router", () => {
  it("should have list, create, update, delete endpoints", () => {
    expect(expenseRouter).toBeDefined();
    // @ts-ignore
    expect(expenseRouter._def.procedures.list).toBeDefined();
    // @ts-ignore
    expect(expenseRouter._def.procedures.create).toBeDefined();
    // @ts-ignore
    expect(expenseRouter._def.procedures.update).toBeDefined();
    // @ts-ignore
    expect(expenseRouter._def.procedures.delete).toBeDefined();
  });

  it("should return paginated list of expenses", async () => {
    // This is a basic integration test mock to ensure the endpoints execute
    const caller = expenseRouter.createCaller({
      user: { id: 1, type: "oauth", email: "test@example.com", name: "Test" },
    });

    const result = await caller.list({ limit: 10 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe(1);
  });

  it("keeps the search's text matches inside the user filter", async () => {
    let where: SQL | undefined;
    dbMock.select.mockImplementationOnce(() => {
      const chain: QueryChain = {
        from: vi.fn(() => chain),
        leftJoin: vi.fn(() => chain),
        where: vi.fn((condition: SQL) => {
          where = condition;
          return chain;
        }),
        orderBy: vi.fn(() => chain),
        limit: vi.fn(() => Promise.resolve([])),
      };
      return chain;
    });
    const caller = expenseRouter.createCaller({
      user: { id: 7, type: "local", email: "search@example.com", name: "Search" },
    });

    await caller.searchTransactions({ query: "كارفور" });

    // and() does not parenthesize its arguments, so the alternatives need their own group:
    // `user = ? and a like ? or b like ?` matches every user's rows through b (api/AGENTS.md rule 3).
    const query = new MySqlDialect().sqlToQuery(where!);
    expect(query.sql).toMatch(
      /^\(`expenses`\.`user_id` = \? and `expenses`\.`user_type` = \? and \(.+ or .+\)\)$/,
    );
    expect(query.params.slice(0, 2)).toEqual([7, "local"]);
  });

  it("expands Arabic letter variants so alternative spellings match", () => {
    const variants = expandArabicSearchVariants("اوبر");
    expect(variants).toContain("اوبر");
    expect(variants).toContain("أوبر");

    const haTaVariants = expandArabicSearchVariants("صيدليه");
    expect(haTaVariants).toContain("صيدليه");
    expect(haTaVariants).toContain("صيدلية");

    const yaVariants = expandArabicSearchVariants("على");
    expect(yaVariants).toContain("على");
    expect(yaVariants).toContain("علي");
  });
});

describe("the person a saved item names", () => {
  it("reads the person category's subcategory", () => {
    expect(namedPersonOf({ category: "أصدقاء", subCategory: "أحمد صاحبي" })).toEqual({
      name: "أحمد",
      relationship: "صاحبي",
    });
  });

  it("keeps the person named beside a purpose, so the save links the contact", () => {
    expect(
      namedPersonOf({ category: "تعليم", subCategory: "مدرسة", personName: " ابني ", personRelationship: "ابن" }),
    ).toEqual({ name: "ابني", relationship: "ابن" });
  });

  it("keeps a named person even without a relationship, and ignores generic placeholders", () => {
    expect(
      namedPersonOf({ category: "تحويل", subCategory: "دين/سلفة", personName: " أحمد " }),
    ).toEqual({ name: "أحمد" });
    expect(namedPersonOf({ category: "تعليم", subCategory: "مدرسة", personName: "مروان" })).toEqual({
      name: "مروان",
    });
    expect(namedPersonOf({ category: "تحويل", subCategory: "دين/سلفة", personName: "شخص" })).toBeNull();
    expect(namedPersonOf({ category: "العائلة", subCategory: "عام" })).toBeNull();
  });
});

describe("learning from the review card", () => {
  const saved = { category: "عناية شخصية", subCategory: "عام", type: "expense", amount: 150 };

  it("reads a category changed on a one-item sentence as a correction", () => {
    expect(reviewCorrection([{ category: "مواصلات", subCategory: "أوبر/كريم" }], saved)).toEqual({
      previousCategory: "مواصلات",
      previousSubCategory: "أوبر/كريم",
    });
  });

  it("compares a chosen purpose by its stored filing, not the names the app sent", () => {
    const proposed = [{ category: "مواصلات", subCategory: "أوبر/كريم" }];
    // The app sends the catalog's names with the purpose ids (mobile review card).
    const kept = reviewedFiling({
      category: "مواصلات", subCategory: "أوبر وتاكسي", type: "expense", amount: 60,
      purpose: { category: "transport", sub: "ride_apps" },
    });
    expect(kept.subCategory).not.toBe("أوبر وتاكسي");
    expect(reviewCorrection(proposed, kept)).toBeNull();
    const changed = reviewedFiling({
      category: "أكل برّه", subCategory: "أخرى", type: "expense", amount: 60,
      purpose: { category: "dining", sub: "other" },
    });
    expect(changed.category).not.toBe("أكل برّه");
    expect(reviewCorrection(proposed, changed)).toEqual({ previousCategory: "مواصلات", previousSubCategory: "أوبر/كريم" });
    expect(reviewedFiling(saved)).toBe(saved);
  });

  it("learns nothing when the category was kept", () => {
    expect(reviewCorrection([{ category: "عناية شخصية" }], saved)).toBeNull();
    expect(reviewCorrection(null, saved)).toBeNull();
  });

  it("in a several-item sentence, learns from the changed item's own clause", () => {
    const parsed = [
      { category: "مواصلات", subCategory: "أوبر/كريم", amount: 150, clause: "اشتريت كريم للوش 150" },
      { category: "أكل وشرب", subCategory: "قهوة وكافيه", amount: 60, clause: "وقهوة 60" },
    ];
    expect(reviewCorrection(parsed, saved)).toEqual({
      previousCategory: "مواصلات",
      previousSubCategory: "أوبر/كريم",
      clause: "اشتريت كريم للوش 150",
    });
    // The item kept as it was teaches nothing.
    expect(reviewCorrection(parsed, { ...saved, category: "أكل وشرب", subCategory: "قهوة وكافيه", amount: 60 })).toBeNull();
  });

  it("does not guess which item was changed when two share the amount or the clause is unknown", () => {
    const twins = [
      { category: "مواصلات", amount: 150, clause: "كريم 150" },
      { category: "أكل وشرب", amount: 150, clause: "غدا 150" },
    ];
    expect(reviewCorrection(twins, saved)).toBeNull();
    expect(reviewCorrection([{ category: "مواصلات", amount: 150 }, { category: "أكل وشرب", subCategory: "قهوة وكافيه", amount: 60 }], saved)).toBeNull();
  });
});

describe("the date an answered question saves on", () => {
  const asked = new Date("2026-09-20T10:00:00Z");
  it("keeps the day the sentence named", () => {
    expect(clarifiedItemDate({ date: "2026-09-19T12:00:00Z" }, asked).toISOString()).toBe("2026-09-19T12:00:00.000Z");
  });
  it("falls back to the day the question was asked, not the day it was answered", () => {
    expect(clarifiedItemDate({}, asked).toISOString()).toBe(asked.toISOString());
    expect(clarifiedItemDate({ date: "not a date" }, asked).toISOString()).toBe(asked.toISOString());
  });
});
