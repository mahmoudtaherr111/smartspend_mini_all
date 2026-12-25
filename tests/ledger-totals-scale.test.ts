/**
 * What an account's page, its balance, the debts, the first suggestions, the budget check and the nightly check cost
 * and say on ten years of entries, against a real `expenses`.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { db, mysqlPool } from "../api/queries/connection";
import { captureAiJobs, captureEvents, cashflowSettlements, expenseDailyRollups, expenses, ledgerCommitmentJobs, ledgerDayChecks, localUsers, scheduledCashflows, systemSettings, userBudgets, userContacts, userPurposeCounts, userWallets } from "../db/schema";
import { invalidateSettingsCache } from "../api/lib/settings-cache";
import { checkUserBudgetExceeded } from "../api/notification-engine";
import { daySpans, runRollupReconciliationJob } from "../api/jobs/rollup-reconciliation-job";
import { loadStarterContext } from "../api/services/agent/starters/context";
import { getDebtAndGam3eyaStanding } from "../api/services/debt-ledger";
import { createLedgerEntry, updateLedgerEntry } from "../api/services/ledger-writer";
import { invalidateFinanceUserCache } from "../api/services/finance-semantic-layer";
import { reconcileRollupsForRange } from "../api/services/rollup-reconciliation";
import { settleBalances, walletBalancesNow } from "../api/services/wallet-balance-now";
import { captureActivity } from "../api/lib/capture/activity";
import { coachRouter } from "../api/coach-router";
import { commitmentsMonth, pendingQuestions } from "../api/services/coach/commitments";
import { walletRouter } from "../api/wallet-router";
import { businessDateKey } from "../api/lib/app-time";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const withDatabase = process.env.RUN_DB_INTEGRATION === "1";

const [LONG, KEEPER, NEW] = [97_301, 97_302, 97_303];
const PEOPLE = [LONG, KEEPER, NEW];
const owner = { userId: LONG, userType: "local" as const };
const [MAIN, CASH, RARE, EMPTY] = [973_011, 973_012, 973_013, 973_014];
const ENTRIES = 14_600;
/** Half past, so no entry is at noon UTC, which stands for a day without a time. */
const END = Date.UTC(2026, 11, 20, 12, 30);
const STEP = Math.floor((3650 * 86_400_000) / ENTRIES);

const wallets = walletRouter.createCaller({ user: { id: LONG, type: "local", role: "user", plan: "free" }, req: new Request("http://localhost"), ip: "127.0.0.1" } as never);

async function clean() {
  if (!withDatabase) return;
  for (const table of [expenses, expenseDailyRollups, ledgerDayChecks, ledgerCommitmentJobs, userPurposeCounts, userWallets, userContacts, userBudgets, cashflowSettlements, scheduledCashflows, captureEvents, captureAiJobs]) {
    await db.delete(table).where(inArray(table.userId, PEOPLE));
  }
  await db.delete(localUsers).where(inArray(localUsers.id, PEOPLE));
  await db.delete(systemSettings).where(eq(systemSettings.key, "capture_financial_version"));
  invalidateSettingsCache();
}

async function put(rows: Array<typeof expenses.$inferInsert>) {
  for (let i = 0; i < rows.length; i += 1_000) await db.insert(expenses).values(rows.slice(i, i + 1_000));
}

/** The rows MySQL reads to run `run` again, statement by statement on one connection. */
async function rowsRead(run: () => Promise<unknown>, table = /`expenses`/): Promise<number> {
  const spy = vi.spyOn(mysqlPool, "query");
  let sent: Array<[string, unknown[]]>;
  try {
    await run();
    sent = (spy.mock.calls as unknown as Array<[{ sql: string } | string, unknown[]?]>)
      .map(([query, values]) => [typeof query === "string" ? query : query.sql, values ?? []] as [string, unknown[]])
      .filter(([text]) => table.test(text) && /^\s*\(?\s*select/i.test(text));
  } finally {
    spy.mockRestore();
  }
  expect(sent.length).toBeGreaterThan(0);
  const connection = await mysqlPool.getConnection();
  try {
    const read = async () => {
      const [rows] = await connection.query("SHOW SESSION STATUS LIKE 'Handler_read%'");
      return (rows as Array<{ Value: string }>).reduce((sum, row) => sum + Number(row.Value), 0);
    };
    const before = await read();
    for (const [text, values] of sent) await connection.query(text, values);
    return (await read()) - before;
  } finally {
    connection.release();
  }
}

describe.runIf(withDatabase)("ten years of a ledger", () => {
  beforeAll(async () => {
    await clean();
    await db.insert(systemSettings).values({ key: "capture_financial_version", value: "cashflow-v1" });
    invalidateSettingsCache();
    await db.insert(localUsers).values(PEOPLE.map((id) => ({ id, phone: `syn-totals-${id}`, name: "Synthetic", password: "synthetic" })));
    await db.insert(userWallets).values([[MAIN, "Main"], [CASH, "Cash"], [RARE, "Rare"], [EMPTY, "Empty"]].map(([id, name]) => (
      { id: Number(id), userId: LONG, userType: "local", name: String(name), provider: "Synthetic", balance: "100.00", balanceObservedAt: new Date("2026-12-01T00:00:00Z") })));
    await put(Array.from({ length: ENTRIES }, (_, i) => {
      const cash = i % 50 === 0;
      return { ...owner, type: "expense", amount: "10.00", category: cash ? "تحويل" : "أكل وشرب", subCategory: cash ? "سحب ATM" : "مطعم", source: "manual",
        movementKind: cash ? "cash_transfer" as const : "spending" as const, movement: "out" as const,
        walletId: i === 100 ? RARE : MAIN, counterWalletId: cash && i !== 100 ? CASH : null, date: new Date(END - (ENTRIES - i) * STEP) };
    }));
    await db.execute(sql`ANALYZE TABLE expenses`);
  }, 120_000);
  afterAll(clean);

  it("reads an account's page and little more, whichever side its entries are on and however rarely it is used", async () => {
    for (const walletId of [MAIN, CASH, RARE, EMPTY]) {
      const read = await rowsRead(() => wallets.getWalletTransactions({ walletId, limit: 50, groupLinkedFees: true }));
      expect(read, `account ${walletId}`).toBeLessThan(300);
    }
    expect((await wallets.getWalletTransactions({ walletId: EMPTY })).items).toEqual([]);
    expect((await wallets.getWalletTransactions({ walletId: RARE })).items).toHaveLength(1);
  });

  it("pages through both sides of an account once each, in order", async () => {
    const seen: number[] = [];
    let cursor: string | undefined;
    let last = Infinity;
    do {
      const page = await wallets.getWalletTransactions({ walletId: CASH, limit: 100, cursor, groupLinkedFees: true });
      for (const item of page.items) {
        expect(item).toMatchObject({ type: "income", movement: "in", walletId: CASH, counterWalletId: MAIN, amount: "10.00" });
        expect(item.date.getTime()).toBeLessThanOrEqual(last);
        last = item.date.getTime();
      }
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen).toHaveLength(ENTRIES / 50 - 1);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("adds up a balance from the entries after it only, on both sides of a move", async () => {
    const observed = new Date(END - 10 * STEP * 50);
    const input = [MAIN, CASH, RARE, EMPTY].map((id) => ({ id, balance: "1000", balanceObservedAt: observed }));
    const after = Array.from({ length: ENTRIES }, (_, i) => i).filter((i) => END - (ENTRIES - i) * STEP > observed.getTime());
    let now!: Awaited<ReturnType<typeof walletBalancesNow>>;
    const read = await rowsRead(async () => { now = await walletBalancesNow(owner, input); });
    expect(now.get(MAIN)?.now).toBe(1000 - after.length * 10);
    expect(now.get(CASH)?.now).toBe(1000 + after.filter((i) => i % 50 === 0).length * 10);
    expect(now.get(EMPTY)?.now).toBe(1000);
    expect(read).toBeLessThan(after.length * 3);
  });

  it("adds up a balance given ten years ago from the last weeks, once its older part is kept", async () => {
    const given = new Date(END - 3_640 * 86_400_000);
    const ids = [MAIN, CASH];
    const input = ids.map((id) => ({ id, balance: "1000", balanceObservedAt: given }));
    await db.update(userWallets).set({ balanceObservedAt: given }).where(inArray(userWallets.id, ids));
    const today = new Date(END);
    const whole = await walletBalancesNow(owner, input, new Date(given.getTime() + 86_400_000));
    await settleBalances(owner, ids, today);
    let now!: Awaited<ReturnType<typeof walletBalancesNow>>;
    const read = await rowsRead(async () => { now = await walletBalancesNow(owner, input, today); });
    expect(now).toEqual(whole);
    // Forty days at four entries a day, each found by its index and then read.
    expect(read).toBeLessThan(500);
  });

  it("reads the messages shown and not the messages of a year, for the list of bank payments", async () => {
    const at = (i: number) => new Date(END - i * 3 * 3_600_000);
    const events = Array.from({ length: 3_000 }, (_, i) => ({ ...owner, status: i === 2_000 ? "review" : "dismissed", kind: "purchase", amount: "10.00", currency: "EGP", occurredAt: at(3_000 - i), firstReceivedAt: at(3_000 - i),
      createdAt: at(3_000 - i), channels: [], primarySignalId: 1, deviceId: 1 }));
    const jobs = Array.from({ length: 3_000 }, (_, i) => ({ ...owner, deviceId: 1, signalId: 973_000_000 + i, status: i === 2_999 ? "queued" : "done", outcome: i === 2_999 ? null : i === 1_500 ? "unreadable" : i % 2 ? "read" : "not_transaction", nextAt: at(0), createdAt: at(3_000 - i) }));
    for (let i = 0; i < 3_000; i += 1_000) {
      await db.insert(captureEvents).values(events.slice(i, i + 1_000));
      await db.insert(captureAiJobs).values(jobs.slice(i, i + 1_000));
    }
    let items!: Awaited<ReturnType<typeof captureActivity>>;
    const read = await rowsRead(async () => { items = await captureActivity(owner); }, /`capture_events`|`capture_ai_jobs`/);
    // The newest, and the payment that still waits for an answer from long before them.
    expect(items.filter((item) => item.state === "review")).toHaveLength(1);
    expect(items.map((item) => item.state)).toContain("processing");
    expect(read).toBeLessThan(150);
  });

  it("reads the payments of the dates shown, for the calendar and the questions on opening", async () => {
    const day = (monthsAgo: number) => { const [y, m] = businessDateKey().split("-").map(Number); return new Date(Date.UTC(y, m - 1 - monthsAgo, 5)).toISOString().slice(0, 10); };
    for (let c = 0; c < 10; c++) {
      const [{ insertId }] = await db.insert(scheduledCashflows).values({ ...owner, kind: "bill", direction: "out", title: `فاتورة ${c}`, amount: "100.00", recurrence: "monthly", startDay: day(120), createdAt: new Date(`${day(120)}T00:00:00Z`), source: "user", status: "active", shape: "recurring" });
      await db.insert(cashflowSettlements).values(Array.from({ length: 120 }, (_, i) => ({ ...owner, cashflowId: insertId, dueDay: day(i + 1), amount: "100.00", source: "declared" })));
    }
    const month = day(1).slice(0, 7);
    let dates!: Awaited<ReturnType<typeof commitmentsMonth>>;
    expect(await rowsRead(async () => { dates = await commitmentsMonth(owner, month); }, /from `cashflow_settlements`/)).toBeLessThan(40);
    expect(dates.map((item) => item.status)).toEqual(Array(10).fill("paid"));
    let asked!: Awaited<ReturnType<typeof pendingQuestions>>;
    expect(await rowsRead(async () => { asked = await pendingQuestions(owner); }, /from `cashflow_settlements`/)).toBeLessThan(60);
    // This month's fifth, when it has come, is the only date nobody paid.
    expect(asked.dueChecks).toHaveLength(day(0) <= businessDateKey() ? 5 : 0);
    const coach = coachRouter.createCaller({ user: { id: LONG, type: "local", role: "user", plan: "free" }, req: new Request("http://localhost"), ip: "127.0.0.1" } as never);
    expect(await rowsRead(() => coach.overview(), /from `cashflow_settlements`/)).toBeLessThan(200);
  });

  it("decides the first suggestions without counting the history", async () => {
    await invalidateFinanceUserCache(LONG, "local");
    const read = await rowsRead(async () => {
      expect(await loadStarterContext(owner, new Date(END))).toMatchObject({ totalEntries: 5, hasBankEntry: false });
    });
    // This cycle and the one before it, read by several of the context's queries.
    expect(read).toBeLessThan(1_500);
  });

  it("shows a debt of 5,400 loans as it was recorded, and each unnamed loan on its own", async () => {
    const keeper = { userId: KEEPER, userType: "local" as const };
    const [{ insertId: customer }] = await db.insert(userContacts).values({ ...keeper, name: "زبون" });
    const loan = (i: number, over: Partial<typeof expenses.$inferInsert> = {}) => ({ ...keeper, type: "expense", amount: "10.00", category: "تحويل", subCategory: "دين/سلفة", source: "manual",
      movementKind: "loan" as const, movement: "out" as const, contactId: customer, date: new Date(END - i * 60_000), ...over });
    await put([...Array.from({ length: 5_400 }, (_, i) => loan(i)), loan(1, { amount: "300.50", type: "income", movement: "in" }), loan(2, { contactId: null, description: "حد", amount: "7.00" }),
      // Saved before kinds were kept: the names say what it is.
      loan(3, { type: "transfer", movementKind: null, amount: "0.50" }), loan(4, { subCategory: "جمعية", movementKind: "gam3eya", contactId: null }), loan(5, { businessId: 9, amount: "999.00" })]);
    const { balances, gam3eya } = await getDebtAndGam3eyaStanding(KEEPER, "local");
    expect(balances).toEqual([
      expect.objectContaining({ contactId: customer, name: "زبون", lent: 54_000.5, received: 300.5, balance: 53_700, count: 5_402, lastDate: new Date(END) }),
      expect.objectContaining({ contactId: null, balance: 7, note: "حد", expenseId: expect.any(Number) }),
    ]);
    expect(gam3eya).toEqual({ paid: 10, received: 0, held: 10, installments: 1 });
  }, 60_000);

  it("reads the month once for the budget check of a save", async () => {
    await db.insert(userBudgets).values({ ...owner, title: "الشهر", monthlyLimit: "1000000.00", status: "active" });
    const spy = vi.spyOn(mysqlPool, "query");
    try {
      await checkUserBudgetExceeded(LONG, "local");
      const reads = (spy.mock.calls as unknown as Array<[{ sql: string } | string]>).map(([query]) => (typeof query === "string" ? query : query.sql)).filter((text) => /from `expenses`/.test(text));
      expect(reads).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe.runIf(withDatabase)("the nightly check of the daily totals", () => {
  const person = { userId: NEW, userType: "local" as const };
  const today = businessDateKey();
  const save = (amount: number, key: string, date = new Date()) => createLedgerEntry(person, {
    type: "expense", amount, category: "أكل وشرب", subCategory: "مطعم", description: "غدا", source: "manual", date, clientRequestId: key }, { countsForStreak: false });
  const marks = () => db.select({ day: ledgerDayChecks.day }).from(ledgerDayChecks).where(eq(ledgerDayChecks.userId, NEW));
  const spent = async () => (await db.select({ day: expenseDailyRollups.day, expense: expenseDailyRollups.expense }).from(expenseDailyRollups).where(eq(expenseDailyRollups.userId, NEW)));

  beforeAll(async () => {
    await clean();
    await db.insert(localUsers).values({ id: NEW, phone: "syn-totals-new", name: "Synthetic", password: "synthetic" });
  });
  afterAll(async () => {
    await clean();
    await mysqlPool.end();
  });

  it("joins consecutive days into one read", () => {
    expect(daySpans(["2026-12-02", "2026-11-30", "2026-12-01", "2026-12-09"])).toEqual([{ from: "2026-11-30", to: "2026-12-02" }, { from: "2026-12-09", to: "2026-12-09" }]);
  });

  it("checks the days written since the last run, however old, and forgets them", async () => {
    const { id } = await save(40, "totals-old", new Date("2024-03-10T10:00:00Z"));
    await save(10, "totals-today");
    await updateLedgerEntry(person, id!, { date: new Date("2024-03-12T10:00:00Z") });
    expect((await marks()).map((row) => row.day).sort()).toEqual(["2024-03-10", "2024-03-12", today]);
    await db.update(expenseDailyRollups).set({ expense: "999.00" }).where(eq(expenseDailyRollups.userId, NEW));

    // A night on which it is not this account's turn: only its written days are compared.
    const night = (offset: number) => new Date(Date.parse(`${today}T10:00:00Z`) + offset * 86_400_000);
    const turn = [0, 1, 2].map(night).find((now) => Math.floor(Date.parse(`${businessDateKey(now)}T00:00:00Z`) / 86_400_000) % 30 !== NEW % 30)!;
    expect(await runRollupReconciliationJob({ now: turn })).toMatchObject({ totalRepairedDays: 3 });

    expect(await marks()).toEqual([]);
    expect(await spent()).toEqual(expect.arrayContaining([{ day: "2024-03-12", expense: "40.00" }, { day: today, expense: "10.00" }]));
    expect((await spent()).some((row) => row.day === "2024-03-10")).toBe(false);
    expect((await runRollupReconciliationJob({ now: turn })).totalRepairedDays).toBe(0);
  }, 60_000);

  it("keeps an entry saved while the check runs", async () => {
    for (let i = 0; i < 40; i++) {
      const saving = save(1, `totals-race-${i}`);
      const checking = new Promise((resolve) => setTimeout(resolve, Math.random() * 12)).then(() => reconcileRollupsForRange(NEW, "local", today, today));
      await Promise.all([saving, checking]);
      expect(Number((await spent()).find((row) => row.day === today)!.expense), `save ${i + 1}`).toBe(11 + i);
    }
  }, 60_000);
});
