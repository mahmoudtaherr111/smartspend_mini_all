import { describe, it, expect, vi } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQL } from "drizzle-orm";
import {
  clarifiedItemDate,
  expenseRouter,
  namedPersonOf,
  resolveSearchDateWindow,
  reviewCorrection,
  reviewedFiling,
  saveClarifiedItems,
} from "./expense-router";
import * as ledgerWriter from "./services/ledger-writer";
import { encodeExpenseCursor, parseExpenseCursor } from "./services/ledger-bundles";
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

  it("should return paginated list of expenses ordered by date then id with a two-part cursor", async () => {
    let orderCols: SQL[] = [];
    let where: SQL | undefined;
    const sampleDate = new Date("2026-12-20T12:00:00.000Z");
    const baseRow = {
      userId: 1,
      userType: "oauth",
      subCategory: null,
      description: null,
      rawText: null,
      placeHint: null,
      paymentMethod: null,
      source: "manual",
      walletId: null,
      contactId: null,
      businessId: null,
      parentExpenseId: null,
      counterWalletId: null,
      classificationLogId: null,
      movementKind: null,
      movement: null,
      status: "confirmed",
      clientRequestId: null,
      createdAt: sampleDate,
      updatedAt: sampleDate,
      purposeCategoryId: null,
      purposeSubId: null,
      purposeVersion: null,
      parsedMetadata: null,
    };
    const sampleRows = [
      { entry: { ...baseRow, id: 10, amount: "100", date: sampleDate, type: "expense", category: "أكل وشرب" }, fee: null },
      { entry: { ...baseRow, id: 9, amount: "50", date: new Date("2026-12-19T12:00:00.000Z"), type: "expense", category: "أكل وشرب" }, fee: null },
    ];
    dbMock.select.mockImplementationOnce(() => {
      const chain: QueryChain = {
        from: vi.fn(() => chain),
        leftJoin: vi.fn(() => chain),
        where: vi.fn((condition: SQL) => {
          where = condition;
          return chain;
        }),
        orderBy: vi.fn((...cols: SQL[]) => {
          orderCols = cols;
          return chain;
        }),
        limit: vi.fn(() => chain),
        offset: vi.fn(() => Promise.resolve(sampleRows)),
      };
      return chain;
    });

    const caller = expenseRouter.createCaller({
      user: { id: 1, type: "oauth", email: "test@example.com", name: "Test" },
    });

    const result = await caller.list({ limit: 1 });
    expect(result.items).toHaveLength(1);
    expect(result.items[0].id).toBe(10);
    expect(result.nextCursor).toBe(`${sampleDate.toISOString()}|10`);

    const dialect = new MySqlDialect();
    const orderSql = orderCols.map((c) => dialect.sqlToQuery(c).sql).join(", ");
    expect(orderSql).toContain("`expenses`.`date` desc");
    expect(orderSql).toContain("`expenses`.`id` desc");
    expect(dialect.sqlToQuery(where!).sql).toContain("`expenses`.`user_id` = ?");
  });

  it("bounds search to a date window by default and accepts explicit date filters", async () => {
    let where: SQL | undefined;
    let orderCols: SQL[] = [];
    // The person's contacts and wallets are read first; the ledger page is the read that joins the fee.
    const names = () => {
      const chain: QueryChain = { from: vi.fn(() => chain), where: vi.fn(() => Promise.resolve([])) };
      return chain;
    };
    dbMock.select.mockImplementationOnce(names).mockImplementationOnce(names);
    dbMock.select.mockImplementationOnce(() => {
      const chain: QueryChain = {
        from: vi.fn(() => chain),
        leftJoin: vi.fn(() => chain),
        where: vi.fn((condition: SQL) => {
          where = condition;
          return chain;
        }),
        orderBy: vi.fn((...cols: SQL[]) => {
          orderCols = cols;
          return chain;
        }),
        limit: vi.fn(() => Promise.resolve([])),
      };
      return chain;
    });
    const caller = expenseRouter.createCaller({
      user: { id: 7, type: "local", email: "search@example.com", name: "Search" },
    });

    // Nothing older than the window: the search ends there.
    dbMock.select.mockImplementationOnce(() => {
      const chain: QueryChain = {
        from: vi.fn(() => chain),
        leftJoin: vi.fn(() => chain),
        where: vi.fn(() => chain),
        orderBy: vi.fn(() => chain),
        limit: vi.fn(() => Promise.resolve([])),
      };
      return chain;
    });
    expect(await caller.searchTransactions({ query: "100" })).toMatchObject({ items: [], nextCursor: null });

    // and() does not parenthesize its arguments, so the alternatives need their own group:
    // `user = ? and a like ? or b like ?` matches every user's rows through b (api/AGENTS.md rule 3).
    const dialect = new MySqlDialect();
    const query = dialect.sqlToQuery(where!);
    expect(query.sql).toContain("`expenses`.`user_id` = ? and `expenses`.`user_type` = ?");
    expect(query.sql).toContain("`expenses`.`date` >=");
    expect(query.sql).toMatch(/`date` >= \? and \(REPLACE\(/);
    expect(query.params.slice(0, 2)).toEqual([7, "local"]);

    const orderSql = orderCols.map((c) => dialect.sqlToQuery(c).sql).join(", ");
    expect(orderSql).toContain("`expenses`.`date` desc");
    expect(orderSql).toContain("`expenses`.`id` desc");
  });

  it("parses two-part (date, id) cursors and rejects malformed values", () => {
    const at = new Date("2026-12-20T12:00:00.000Z");
    const encoded = encodeExpenseCursor(at, 42);
    expect(encoded).toBe("2026-12-20T12:00:00.000Z|42");
    expect(parseExpenseCursor(encoded)).toEqual({ date: at, id: 42 });
    expect(() => parseExpenseCursor("not-a-cursor")).toThrow();
    expect(() => parseExpenseCursor("2026-12-20T12:00:00.000Z|0")).toThrow();
    expect(() => parseExpenseCursor("invalid-date|5")).toThrow();
  });

  it("caps explicit search date spans to one year and defaults to 180 days", () => {
    const now = new Date("2026-12-23T10:00:00.000Z");
    const def = resolveSearchDateWindow(undefined, undefined, now);
    expect(def.endExclusive).toBeUndefined();
    expect(Math.round((now.getTime() - def.start.getTime()) / 86_400_000)).toBe(180);

    const clamped = resolveSearchDateWindow("2016-01-01", "2026-12-23", now);
    expect(clamped.endExclusive).toBeDefined();
    expect(Math.round((clamped.endExclusive!.getTime() - clamped.start.getTime()) / 86_400_000)).toBe(366);

    expect(() => resolveSearchDateWindow("not-a-date", undefined, now)).toThrow(/التاريخ/);
    expect(() => resolveSearchDateWindow(undefined, "2026-99-99", now)).toThrow(/التاريخ/);
  });

  it("filters expense.list by contactId when requested", async () => {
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
        limit: vi.fn(() => chain),
        offset: vi.fn(() => Promise.resolve([])),
      };
      return chain;
    });

    const caller = expenseRouter.createCaller({
      user: { id: 7, type: "local", email: "c@example.com", name: "C" },
    });
    await caller.list({ contactId: 42, limit: 50 });

    const dialect = new MySqlDialect();
    const query = dialect.sqlToQuery(where!);
    expect(query.sql).toContain("`expenses`.`contact_id` = ?");
    expect(query.params).toContain(42);
  });

  it("shifts firstEntryMonth back to the financial month before payday", async () => {
    const { financialMonthKeyForDay } = await import("./services/financial-month");
    expect(financialMonthKeyForDay("2026-03-05", 25)).toBe("2026-02");
    expect(financialMonthKeyForDay("2026-03-25", 25)).toBe("2026-03");
    expect(financialMonthKeyForDay("2026-01-10", 25)).toBe("2025-12");
    expect(financialMonthKeyForDay("2026-02-28", 31)).toBe("2026-02");
    expect(financialMonthKeyForDay("2026-02-27", 31)).toBe("2026-01");
    expect(financialMonthKeyForDay("2026-03-05", 1)).toBe("2026-03");
    expect(financialMonthKeyForDay("2026-03-05", null)).toBe("2026-03");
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

describe("saveClarifiedItems", () => {
  it("forwards placeHint and paymentMethod into insertLedgerEntriesInTx", async () => {
    const insertSpy = vi.spyOn(ledgerWriter, "insertLedgerEntriesInTx").mockResolvedValue([42]);
    const streakSpy = vi.spyOn(ledgerWriter, "bumpStreakInTx").mockResolvedValue(undefined);
    try {
      const saved = await saveClarifiedItems(
        {} as ledgerWriter.LedgerTx,
        [
          {
            amount: 185,
            type: "expense",
            category: "أكل وشرب",
            subCategory: "مطاعم",
            description: "غدا سريع",
            placeHint: "كشري التحرير",
            paymentMethod: "card",
          },
        ],
        {
          userId: 1,
          userType: "oauth",
          rawText: "دفعت 185 كشري التحرير بالكارت",
          source: "clarification",
          askedAt: new Date("2026-10-19T12:00:00.000Z"),
        },
      );
      expect(saved).toHaveLength(1);
      expect(insertSpy).toHaveBeenCalledTimes(1);
      const passedEntries = insertSpy.mock.calls[0]?.[2];
      expect(passedEntries?.[0]).toMatchObject({
        placeHint: "كشري التحرير",
        paymentMethod: "card",
      });
      expect(streakSpy).toHaveBeenCalledTimes(1);
    } finally {
      insertSpy.mockRestore();
      streakSpy.mockRestore();
    }
  });
});
