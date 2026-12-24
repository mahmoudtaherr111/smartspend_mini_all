/**
 * `walletBalancesNow` against a real `expenses`: a card's balance is the last one known moved by the confirmed
 * transactions after it, only the owner's, a move between two own accounts counted on both, and a balance whose time
 * is unknown left alone.
 */
import { movementColumns } from "../contracts/ledger-movement";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { db, mysqlPool } from "../api/queries/connection";
import { walletBalancesNow } from "../api/services/wallet-balance-now";
import { expenses } from "../db/schema";

// Needs a migrated MySQL database: npm run test:db (docs/guides/testing.md).
const itWithDatabase = it.runIf(process.env.RUN_DB_INTEGRATION === "1");

const owner = { userId: 88_971, userType: "local" as const };
const stranger = { userId: 88_972, userType: "local" as const };
const CARD = 7_801;
const WALLET = 7_802;
const OBSERVED = new Date("2026-12-06T16:47:51Z");

async function clean() {
  for (const who of [owner, stranger]) {
    await db.delete(expenses).where(and(eq(expenses.userId, who.userId), eq(expenses.userType, who.userType)));
  }
}

async function row(
  values: { type: string; amount: number; date: string; walletId?: number | null; status?: string; movement?: Partial<typeof expenses.$inferInsert> },
  who: typeof owner = owner,
) {
  await db.insert(expenses).values({
    userId: who.userId,
    userType: who.userType,
    type: values.type,
    amount: values.amount.toFixed(2),
    category: "test",
    description: "test",
    rawText: "test",
    source: "manual",
    date: new Date(values.date),
    walletId: values.walletId === undefined ? CARD : values.walletId,
    ...(values.status ? { status: values.status } : {}),
    ...movementColumns(values, null),
    ...values.movement,
  });
}

describe("a card's balance now", () => {
  beforeEach(clean);
  afterAll(async () => {
    await clean();
    await mysqlPool.end();
  });

  itWithDatabase("moves the last known balance by the confirmed transactions after it", async () => {
    await row({ type: "expense", amount: 1000, date: "2026-12-08T00:38:08Z" });
    await row({ type: "income", amount: 50, date: "2026-12-08T01:40:28Z" });
    // Before the balance was given: already inside it.
    await row({ type: "expense", amount: 60, date: "2026-12-06T16:43:04Z" });
    // Still waiting for the person: not money that moved.
    await row({ type: "expense", amount: 30, date: "2026-12-08T02:00:00Z", status: "pending" });
    // Another person's card with the same id never counts.
    await row({ type: "expense", amount: 500, date: "2026-12-08T02:00:00Z" }, stranger);

    const now = await walletBalancesNow(owner, [{ id: CARD, balance: "100.00", balanceObservedAt: OBSERVED }]);
    expect(now.get(CARD)).toEqual({ now: -850, moved: -950 });
  });

  itWithDatabase("counts a move between two own accounts out of one and into the other", async () => {
    await row({
      type: "transfer",
      amount: 200,
      date: "2026-12-07T10:00:00Z",
      movement: { movementKind: "own_transfer", movement: "out", counterWalletId: WALLET },
    });
    const now = await walletBalancesNow(owner, [
      { id: CARD, balance: "1000", balanceObservedAt: OBSERVED },
      { id: WALLET, balance: "0", balanceObservedAt: OBSERVED },
    ]);
    expect(now.get(CARD)?.now).toBe(800);
    expect(now.get(WALLET)?.now).toBe(200);
  });

  itWithDatabase("leaves a balance of unknown age, and no balance, as they are", async () => {
    await row({ type: "expense", amount: 40, date: "2026-12-08T00:00:00Z" });
    const now = await walletBalancesNow(owner, [
      { id: CARD, balance: "100", balanceObservedAt: null },
      { id: WALLET, balance: null, balanceObservedAt: OBSERVED },
    ]);
    expect(now.get(CARD)).toEqual({ now: 100, moved: 0 });
    expect(now.get(WALLET)).toEqual({ now: null, moved: 0 });
  });
});
