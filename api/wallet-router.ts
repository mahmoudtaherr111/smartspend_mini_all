import { z } from "zod";
import { bumpFinanceCacheGen } from "./services/finance-semantic-layer";
import { router, authedProcedure } from "./middleware";
import { db } from "./queries/connection";
import { userWallets, expenses, captureMarkers } from "../db/schema";
import { eq, and, or, desc, gte, lt, like, sql, inArray } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { counterWalletSql, ledgerMovementSql } from "./services/ledger-semantics";
import { financialMovement, movementOf } from "../contracts/ledger-movement";
import { lockLedgerOwner } from "./services/ledger-writer";
import { ledgerBundle, ledgerBundleColumns, ledgerBundleJoin, ledgerEntryWithPurpose, linkedLedgerFee, standaloneLedgerRowSql } from "./services/ledger-bundles";
import { businessDateKey } from "./lib/app-time";
import { getSystemSettings } from "./lib/settings-cache";
import { walletBalancePolicies } from "./services/wallet-balance-policy";
import { walletBalancesNow } from "./services/wallet-balance-now";
import { reportPeriod } from "./services/financial-month";
import { setWalletMark, walletMarksOf } from "./lib/capture/markers";
import { getCaptureCatalog } from "./lib/capture/catalog";

/**
 * How a wallet is told apart in bank messages (decision 0068): the bank or wallet that sends them (a catalog slug) and
 * a word only its messages carry. Null clears either; leaving it out keeps what is there.
 */
const walletMessageLink = {
  captureSourceSlug: z.string().trim().max(60).nullable().optional(),
  captureMark: z.string().trim().max(60).nullable().optional(),
};

/** The source as stored: an active catalog slug, or null; anything else is refused with a message. */
async function checkedSource(slug: string | null | undefined): Promise<string | null | undefined> {
  if (slug === undefined) return undefined;
  if (!slug) return null;
  const catalog = await getCaptureCatalog();
  if (!catalog.sources.some((source) => source.slug === slug && source.status === "active")) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "اختار البنك أو المحفظة من القايمة." });
  }
  return slug;
}

/**
 * A balance as the client typed it, stored in a decimal(12,2) column. Arabic digits and thousands separators are
 * read; anything that is not an amount is refused with a message, where it used to reach MySQL as it was.
 */
export const walletBalanceSchema = z
  .string()
  .trim()
  .transform((value) =>
    value.replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/[,،\s]/g, "").replace("٫", "."),
  )
  .pipe(z.string().regex(/^-?\d{1,10}(?:\.\d{1,2})?$/, "الرصيد لازم يكون رقم، زي 1500 أو 1500.50"));

export const walletRouter = router({
  getWallets: authedProcedure.query(async ({ ctx }) => {
    const rows = await db
      .select()
      .from(userWallets)
      .where(
        and(
          eq(userWallets.userId, ctx.user.id as number),
          eq(userWallets.userType, ctx.user.type),
        ),
      )
      .orderBy(userWallets.createdAt);
    const enabled = (await getSystemSettings()).capture_financial_version === "cashflow-v1";
    const policy = enabled ? await walletBalancePolicies({ userId: ctx.user.id, userType: ctx.user.type }) : null;
    // `balance` stays the last one given (what the edit form shows); `currentBalance` is it moved by what came after.
    const now = await walletBalancesNow({ userId: ctx.user.id as number, userType: ctx.user.type }, rows);
    const marks = await walletMarksOf({ userId: ctx.user.id as number, userType: ctx.user.type });
    return rows.map((row) => ({
      ...row,
      captureMark: marks.get(row.id) ?? null,
      currentBalance: now.get(row.id)?.now ?? null,
      balanceMoved: now.get(row.id)?.moved ?? 0,
      balanceKind: policy?.kinds.get(row.id) ?? "unknown",
      cashBalanceIncluded: !policy?.creditWalletIds.has(row.id),
    }));
  }),

  getWalletTransactions: authedProcedure
    .input(
      z.object({
        walletId: z.number(),
        limit: z.number().min(1).max(200).default(50),
        offset: z.number().min(0).default(0),
        groupLinkedFees: z.boolean().default(false),
      }),
    )
    .query(async ({ ctx, input }) => {
      const walletExpenses = await db
        .select(ledgerBundleColumns)
        .from(expenses)
        .leftJoin(linkedLedgerFee, ledgerBundleJoin)
        .where(
          and(
            eq(expenses.userId, ctx.user.id as number),
            eq(expenses.userType, ctx.user.type),
            or(eq(expenses.walletId, input.walletId), sql`${counterWalletSql} = ${input.walletId}`),
            ...(input.groupLinkedFees ? [standaloneLedgerRowSql] : []),
          ),
        )
        .orderBy(desc(expenses.date))
        .limit(input.limit)
        .offset(input.offset);

      return walletExpenses.map(({ entry: row, fee }) => {
        const financial = financialMovement(row);
        if (row.walletId === input.walletId || financial?.counterWalletId !== input.walletId) return input.groupLinkedFees ? ledgerBundle(row, fee, input.walletId) : { ...ledgerEntryWithPurpose(row), bundle: null };
        const incoming = movementOf(row) === "out";
        const view = { ...ledgerEntryWithPurpose(row), type: incoming ? "income" : "expense", amount: Math.abs(Number(row.amount)).toFixed(2), walletId: input.walletId,
          parsedMetadata: { ...(row.parsedMetadata as Record<string, unknown> | null), financial: { ...financial, movement: incoming ? "in" : "out" }, walletView: { originalWalletId: row.walletId } } };
        return input.groupLinkedFees ? ledgerBundle(view, fee, input.walletId) : { ...view, bundle: null };
      });
    }),

  /**
   * A wallet's money in and out over one month, summed on the server in Cairo days (from payday with one), over every
   * row of the month rather than a page of them. `month` defaults to the current Cairo calendar month. Money in is
   * income and refunds; money out is spending; transfers move money between the person's own accounts and count in
   * neither.
   */
  getWalletMonth: authedProcedure
    .input(
      z.object({
        walletId: z.number().int().positive(),
        month: z.string().regex(/^\d{4}-\d{2}$/).optional(),
        salaryDay: z.number().int().min(1).max(31).nullable().optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const month = input.month ?? businessDateKey().slice(0, 7);
      const { current } = reportPeriod(month, input.salaryDay);
      const incoming = sql`((${expenses.walletId} = ${input.walletId} AND ${ledgerMovementSql} = 'in') OR (${counterWalletSql} = ${input.walletId} AND (${expenses.walletId} IS NULL OR ${expenses.walletId} <> ${input.walletId}) AND ${ledgerMovementSql} = 'out'))`;
      const outgoing = sql`((${expenses.walletId} = ${input.walletId} AND ${ledgerMovementSql} = 'out') OR (${counterWalletSql} = ${input.walletId} AND (${expenses.walletId} IS NULL OR ${expenses.walletId} <> ${input.walletId}) AND ${ledgerMovementSql} = 'in'))`;
      const [row] = await db
        .select({
          moneyIn: sql<string>`COALESCE(SUM(CASE WHEN ${incoming} THEN ABS(${expenses.amount}) ELSE 0 END), 0)`,
          moneyOut: sql<string>`COALESCE(SUM(CASE WHEN ${outgoing} THEN ABS(${expenses.amount}) ELSE 0 END), 0)`,
          count: sql<number>`COUNT(*)`,
        })
        .from(expenses)
        .where(
          and(
            eq(expenses.userId, ctx.user.id as number),
            eq(expenses.userType, ctx.user.type),
            or(eq(expenses.walletId, input.walletId), sql`${counterWalletSql} = ${input.walletId}`),
            gte(expenses.date, current.startUtc),
            lt(expenses.date, current.endUtc),
            sql`(${expenses.status} IS NULL OR ${expenses.status} = 'confirmed')`,
          ),
        );
      return {
        month,
        moneyIn: Number(row?.moneyIn ?? 0),
        moneyOut: Number(row?.moneyOut ?? 0),
        count: Number(row?.count ?? 0),
      };
    }),

  createWallet: authedProcedure
    .input(
      z.object({
        name: z.string().min(1).max(100),
        provider: z.string().min(1).max(50),
        lastFourDigits: z.string().max(4).optional(),
        balance: walletBalanceSchema.optional(),
        ...walletMessageLink,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const owner = { userId: ctx.user.id as number, userType: ctx.user.type };
      const source = await checkedSource(input.captureSourceSlug);
      const insertId = await db.transaction(async (tx) => {
        await lockLedgerOwner(tx, owner);
        const [insertResult] = await tx.insert(userWallets).values({
          userId: owner.userId,
          userType: owner.userType,
          name: input.name,
          provider: input.provider,
          lastFourDigits: input.lastFourDigits || null,
          balance: input.balance || "0.00",
          // When the balance was given and by whom, so an old figure is never taken for today's.
          ...(input.balance !== undefined ? { balanceObservedAt: new Date(), balanceSource: "user" } : {}),
          ...(source ? { captureSourceSlug: source } : {}),
        });
        if (input.captureMark) await setWalletMark(tx, owner, insertResult.insertId, input.captureMark);
        return insertResult.insertId;
      });
      return { success: true, insertId };
    }),

  updateWallet: authedProcedure
    .input(
      z.object({
        id: z.number(),
        name: z.string().min(1).max(100).optional(),
        provider: z.string().min(1).max(50).optional(),
        lastFourDigits: z.string().max(4).optional(),
        balance: walletBalanceSchema.optional(),
        ...walletMessageLink,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const owner = { userId: ctx.user.id as number, userType: ctx.user.type };
      const source = await checkedSource(input.captureSourceSlug);
      const updateData: any = {};
      if (source !== undefined) updateData.captureSourceSlug = source;
      if (input.name !== undefined) updateData.name = input.name;
      if (input.provider !== undefined) updateData.provider = input.provider;
      if (input.lastFourDigits !== undefined)
        updateData.lastFourDigits = input.lastFourDigits || null;
      if (input.balance !== undefined) {
        updateData.balance = input.balance;
        updateData.balanceObservedAt = new Date();
        updateData.balanceSource = "user";
      }

      const mine = and(eq(userWallets.id, input.id), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType));
      await db.transaction(async (tx) => {
        await lockLedgerOwner(tx, owner);
        const [wallet] = await tx.select({ id: userWallets.id }).from(userWallets).where(mine);
        if (!wallet) throw new TRPCError({ code: "NOT_FOUND", message: "المحفظة مش موجودة في حسابك." });
        if (Object.keys(updateData).length) await tx.update(userWallets).set(updateData).where(mine);
        if (input.captureMark !== undefined) await setWalletMark(tx, owner, input.id, input.captureMark);
      });
      return { success: true };
    }),

  deleteWallet: authedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      await db.transaction(async (tx) => {
        await lockLedgerOwner(tx, { userId: ctx.user.id as number, userType: ctx.user.type });
        await tx.delete(captureMarkers).where(and(eq(captureMarkers.userId, ctx.user.id as number), eq(captureMarkers.userType, ctx.user.type), inArray(captureMarkers.kind, ["wallet_kind", "wallet_mark"]), like(captureMarkers.value, `${input.id}:%`)));
        await tx.update(expenses).set({ parsedMetadata: sql`JSON_REMOVE(${expenses.parsedMetadata}, '$.financial.counterWalletId')` }).where(and(
          eq(expenses.userId, ctx.user.id as number), eq(expenses.userType, ctx.user.type), sql`${counterWalletSql} = ${input.id}`,
        ));
        // Nullify foreign keys on linked expenses first to prevent orphaned references
        await tx
          .update(expenses)
          .set({ walletId: null })
          .where(
            and(
              eq(expenses.walletId, input.id),
              eq(expenses.userId, ctx.user.id as number),
              eq(expenses.userType, ctx.user.type),
            ),
          );

        await tx
          .delete(userWallets)
          .where(
            and(
              eq(userWallets.id, input.id),
              eq(userWallets.userId, ctx.user.id as number),
              eq(userWallets.userType, ctx.user.type),
            ),
          );
      });
      // The wallet's rows lost their wallet: per-wallet figures are cached, and read them.
      await bumpFinanceCacheGen(ctx.user.id as number, ctx.user.type as "oauth" | "local");
      return { success: true };
    }),
});
