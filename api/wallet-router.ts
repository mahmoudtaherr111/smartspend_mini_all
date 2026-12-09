import { z } from "zod";
import { bumpFinanceCacheGen } from "./services/finance-semantic-layer";
import { router, authedProcedure } from "./middleware";
import { db } from "./queries/connection";
import { userWallets, expenses, captureMarkers, captureEvents } from "../db/schema";
import { eq, and, or, desc, gte, lt, like, sql } from "drizzle-orm";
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
import { CAPTURE_WALLET_KINDS } from "../contracts/capture";
import { declineKeyOf } from "./lib/capture/accounts-from-messages";
import { WALLET_DIGITS_MAX, removeWalletLinks, setCreditPosition, setWalletAuto, setWalletDigits, setWalletLimit, setWalletSender, walletLinksOf, type WalletLinks } from "./lib/capture/wallet-links";
import { sameDigits } from "./lib/capture/wallet-choice";

/**
 * How a wallet is told apart in bank messages (decision 0068): the bank or wallet that sends them (a catalog slug) and
 * a word only its messages carry. Null clears either; leaving it out keeps what is there.
 */
const walletMessageLink = {
  captureSourceSlug: z.string().trim().max(60).nullable().optional(),
  captureMark: z.string().trim().max(60).nullable().optional(),
  /** More last digits of the same account (decision 0069): a debit card joined to its account, a renewed card. */
  extraDigits: z.array(z.string().trim().regex(/^\d{3,4}$/, "اكتب آخر 3 أو 4 أرقام.")).max(WALLET_DIGITS_MAX).optional(),
  /** The balance type, set with the wallet (it was a separate step before). */
  balanceKind: z.enum(CAPTURE_WALLET_KINDS).optional(),
  /** A credit card's limit; null removes it. */
  creditLimit: z.string().trim().nullable().optional(),
  /** What is owed on a credit card now: stored as its position, minus that (decision 0069). */
  owed: z.string().trim().optional(),
};

/** Three or four digits, or nothing; Arabic digits are read. */
const lastDigitsSchema = z.string().trim().max(4)
  .transform((value) => value.replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))))
  .refine((value) => value === "" || /^\d{3,4}$/.test(value), "اكتب آخر 3 أو 4 أرقام.");

/** A positive amount as the client typed it, or null. */
function moneyOrNull(raw: string | null | undefined, message: string): string | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw.trim() === "") return null;
  const parsed = walletBalanceSchema.safeParse(raw);
  if (!parsed.success || Number(parsed.data) < 0) throw new TRPCError({ code: "BAD_REQUEST", message });
  return parsed.data;
}

/**
 * Writes what a wallet knows about its messages and its balance type, in the caller's transaction. A credit card
 * keeps its position as its balance (decision 0069): what is owed, negated.
 */
async function writeWalletFacts(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  owner: { userId: number; userType: string },
  walletId: number,
  input: { extraDigits?: string[]; balanceKind?: (typeof CAPTURE_WALLET_KINDS)[number]; creditLimit?: string | null; owed?: string },
) {
  if (input.extraDigits !== undefined) await setWalletDigits(tx, owner, walletId, input.extraDigits);
  if (input.balanceKind !== undefined) {
    const kindOf = and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "wallet_kind"), like(captureMarkers.value, `${walletId}:%`));
    const [before] = await tx.select({ value: captureMarkers.value }).from(captureMarkers).where(kindOf);
    await tx.delete(captureMarkers).where(kindOf);
    await tx.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind: "wallet_kind", value: `${walletId}:${input.balanceKind}` });
    // A card that becomes a credit card now, or whose debt is given now, keeps its position; one that was already a
    // credit card keeps whatever its balance meant until its debt is given.
    const wasCredit = before?.value === `${walletId}:credit`;
    const owedGiven = input.owed !== undefined && input.owed.trim() !== "";
    // A balance already there meant the money (or the credit) available: it is no debt until the debt is given.
    const [row] = await tx.select({ balance: userWallets.balance }).from(userWallets)
      .where(and(eq(userWallets.id, walletId), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType)));
    const holdsBalance = Number(row?.balance ?? 0) !== 0;
    if (input.balanceKind !== "credit") await setCreditPosition(tx, owner, walletId, false);
    else if (owedGiven || (!wasCredit && !holdsBalance)) await setCreditPosition(tx, owner, walletId, true);
  } else if (input.owed !== undefined && input.owed.trim() !== "") {
    await setCreditPosition(tx, owner, walletId, true);
  }
  const limit = moneyOrNull(input.creditLimit, "الحد لازم يكون رقم، زي 20000.");
  if (limit !== undefined) await setWalletLimit(tx, owner, walletId, limit);
  const owed = moneyOrNull(input.owed, "اللي عليك لازم يكون رقم، زي 3400.");
  if (owed) {
    await tx.update(userWallets).set({ balance: (-Number(owed)).toFixed(2), balanceObservedAt: new Date(), balanceSource: "user" })
      .where(and(eq(userWallets.id, walletId), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType)));
  }
}

/** A credit card's figures for the app: owed and available, when they can be told (a balance was ever given). */
function creditFigures(kind: string, links: WalletLinks | undefined, now: number | null, known: boolean) {
  if (kind !== "credit" || !known) return { owed: null, available: null };
  const limit = links?.limit ?? null;
  if (links?.creditPosition) {
    if (now === null) return { owed: null, available: null };
    return { owed: Math.max(0, -now), available: limit === null ? null : Math.round((limit + now) * 100) / 100 };
  }
  // Saved before decision 0069: the balance was the credit still available.
  return { owed: limit !== null && now !== null ? Math.max(0, Math.round((limit - now) * 100) / 100) : null, available: now };
}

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
    const links = await walletLinksOf({ userId: ctx.user.id as number, userType: ctx.user.type });
    return rows.map((row) => {
      const link = links.get(row.id);
      const balanceKind = policy?.kinds.get(row.id) ?? "unknown";
      const currentBalance = now.get(row.id)?.now ?? null;
      return {
        ...row,
        captureMark: marks.get(row.id) ?? null,
        currentBalance,
        balanceMoved: now.get(row.id)?.moved ?? 0,
        balanceKind,
        cashBalanceIncluded: !policy?.creditWalletIds.has(row.id),
        // Decision 0069: how its messages find it, whether it was made from them, and a credit card's figures.
        captureSender: link?.sender ?? null,
        extraDigits: link?.extraDigits ?? [],
        fromMessages: link?.auto ?? null,
        creditLimit: link?.limit ?? null,
        creditPosition: link?.creditPosition ?? false,
        ...creditFigures(balanceKind, link, currentBalance, !!row.balanceObservedAt || Number(row.balance) !== 0),
      };
    });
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
        lastFourDigits: lastDigitsSchema.optional(),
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
        await writeWalletFacts(tx, owner, insertResult.insertId, input);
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
        lastFourDigits: lastDigitsSchema.optional(),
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
        await writeWalletFacts(tx, owner, input.id, input);
        // Edited by the person: no longer a new account to look at.
        await setWalletAuto(tx, owner, input.id, null);
      });
      await bumpFinanceCacheGen(owner.userId, owner.userType as "oauth" | "local");
      return { success: true };
    }),

  deleteWallet: authedProcedure
    .input(z.object({ id: z.number() }))
    .mutation(async ({ ctx, input }) => {
      const owner = { userId: ctx.user.id as number, userType: ctx.user.type };
      await db.transaction(async (tx) => {
        await lockLedgerOwner(tx, owner);
        // An account made from messages and deleted is the person's no: it is never made again (decision 0069).
        const links = (await walletLinksOf(owner, tx)).get(input.id);
        if (links?.auto) {
          const [row] = await tx.select({ source: userWallets.captureSourceSlug, digits: userWallets.lastFourDigits }).from(userWallets)
            .where(and(eq(userWallets.id, input.id), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType)));
          const key = row ? declineKeyOf({ sourceSlug: row.source, sender: row.source ? null : links.sender }, row.digits) : null;
          if (key) await tx.insert(captureMarkers).ignore().values({ ...owner, kind: "no_wallet", value: key });
        }
        await removeWalletLinks(tx, owner, input.id);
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

  /** The person looked at an account made from messages: it is no longer marked new (decision 0069). */
  reviewWallet: authedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const owner = { userId: ctx.user.id as number, userType: ctx.user.type };
      await db.transaction(async (tx) => {
        await lockLedgerOwner(tx, owner);
        const [wallet] = await tx.select({ id: userWallets.id }).from(userWallets)
          .where(and(eq(userWallets.id, input.id), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType)));
        if (!wallet) throw new TRPCError({ code: "NOT_FOUND", message: "المحفظة مش موجودة في حسابك." });
        if ((await walletLinksOf(owner, tx)).get(input.id)?.auto === "new") await setWalletAuto(tx, owner, input.id, "seen");
      });
      return { success: true };
    }),

  /**
   * Joins one account into another (decision 0069): a debit card made apart from its bank account, two accounts of
   * one card. Its rows and moves land on the other, its digits, sender and word join it, and it is deleted. The
   * other account's balance stays what it is.
   */
  mergeWallet: authedProcedure
    .input(z.object({ fromId: z.number().int().positive(), intoId: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      if (input.fromId === input.intoId) throw new TRPCError({ code: "BAD_REQUEST", message: "اختار حساب تاني." });
      const owner = { userId: ctx.user.id as number, userType: ctx.user.type };
      const mineWallet = (id: number) => and(eq(userWallets.id, id), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType));
      await db.transaction(async (tx) => {
        await lockLedgerOwner(tx, owner);
        const [from] = await tx.select().from(userWallets).where(mineWallet(input.fromId));
        const [into] = await tx.select().from(userWallets).where(mineWallet(input.intoId));
        if (!from || !into) throw new TRPCError({ code: "NOT_FOUND", message: "المحفظة مش موجودة في حسابك." });
        const links = await walletLinksOf(owner, tx);
        const fromLinks = links.get(from.id);
        const intoLinks = links.get(into.id);
        const marks = await walletMarksOf(owner, tx);
        const mineRows = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
        // A move between the two is now inside one account: it keeps no counter account.
        await tx.update(expenses).set({ parsedMetadata: sql`JSON_REMOVE(${expenses.parsedMetadata}, '$.financial.counterWalletId')` })
          .where(and(mineRows, sql`${counterWalletSql} = ${from.id}`, eq(expenses.walletId, into.id)));
        await tx.update(expenses).set({ parsedMetadata: sql`JSON_REMOVE(${expenses.parsedMetadata}, '$.financial.counterWalletId')` })
          .where(and(mineRows, sql`${counterWalletSql} = ${into.id}`, eq(expenses.walletId, from.id)));
        await tx.update(expenses).set({ parsedMetadata: sql`JSON_SET(${expenses.parsedMetadata}, '$.financial.counterWalletId', ${into.id})` })
          .where(and(mineRows, sql`${counterWalletSql} = ${from.id}`));
        await tx.update(expenses).set({ walletId: into.id }).where(and(mineRows, eq(expenses.walletId, from.id)));
        await tx.update(captureEvents).set({ walletId: into.id })
          .where(and(eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType), eq(captureEvents.walletId, from.id)));
        // Every digit of the one joins the other; its sender and word too, where the other has none.
        const digits = [...(intoLinks?.extraDigits ?? []), ...[from.lastFourDigits, ...(fromLinks?.extraDigits ?? [])]
          .filter((value): value is string => !!value && !sameDigits(into.lastFourDigits, value))];
        await setWalletDigits(tx, owner, into.id, [...new Set(digits)].slice(0, WALLET_DIGITS_MAX));
        if (!into.captureSourceSlug && from.captureSourceSlug && !intoLinks?.sender) await tx.update(userWallets).set({ captureSourceSlug: from.captureSourceSlug }).where(mineWallet(into.id));
        if (!into.captureSourceSlug && !from.captureSourceSlug && fromLinks?.sender && !intoLinks?.sender) await setWalletSender(tx, owner, into.id, fromLinks.sender);
        const fromMark = marks.get(from.id);
        if (fromMark && !marks.has(into.id)) await setWalletMark(tx, owner, into.id, fromMark);
        await removeWalletLinks(tx, owner, from.id);
        await tx.delete(userWallets).where(mineWallet(from.id));
      });
      await bumpFinanceCacheGen(owner.userId, owner.userType as "oauth" | "local");
      return { success: true };
    }),

  /**
   * Last digits seen in the person's messages from one bank or wallet in 90 days, for the form's chips, with the
   * account that holds each. Digits only: no message text.
   */
  seenDigits: authedProcedure
    .input(z.object({ captureSourceSlug: z.string().trim().min(1).max(60) }))
    .query(async ({ ctx, input }) => {
      const owner = { userId: ctx.user.id as number, userType: ctx.user.type };
      const rows = await db
        .selectDistinct({ card: captureEvents.cardSuffix, account: captureEvents.accountSuffix })
        .from(captureEvents)
        .where(and(eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType), eq(captureEvents.sourceSlug, input.captureSourceSlug),
          gte(captureEvents.createdAt, new Date(Date.now() - 90 * 24 * 3600_000))))
        .limit(50);
      const digits = [...new Set(rows.flatMap((row) => [row.card, row.account]).filter((value): value is string => !!value && /^\d{3,4}$/.test(value.slice(-4)))
        .map((value) => value.slice(-4)))];
      const wallets = await db.select({ id: userWallets.id, name: userWallets.name, digits: userWallets.lastFourDigits }).from(userWallets)
        .where(and(eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType)));
      const links = await walletLinksOf(owner);
      return digits.slice(0, 8).map((value) => {
        const holder = wallets.find((wallet) => sameDigits(wallet.digits, value) || (links.get(wallet.id)?.extraDigits ?? []).some((extra) => sameDigits(extra, value)));
        return { digits: value, walletId: holder?.id ?? null, walletName: holder?.name ?? null };
      });
    }),
});
