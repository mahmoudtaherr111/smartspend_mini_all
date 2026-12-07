/**
 * One payment written twice: the person typed it («دفعت النت 300», or «دفعته» on a commitment), then the bank's
 * message for it arrived and was recorded too (decision 3 of the 2026-12 plan, decision 0064). Capture's own matching
 * only compares messages with messages, so the two rows stood side by side and the month counted the payment twice.
 *
 * After a captured payment is recorded, a typed row of the same amount and direction within three days of it is
 * looked for. With exactly one, both rows carry the question «دي نفس العملية؟» (`samePending`), asked in the bank
 * row's transaction. "Yes" keeps the bank's row, the more exact one, and takes over what the typed row knew: the
 * commitment it paid, its chosen purpose, its person; then the typed row is deleted through the ledger writer. "No"
 * keeps both and is never asked again for that pair.
 */
import { TRPCError } from "@trpc/server";
import Decimal from "decimal.js";
import { and, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { cashflowSettlements, expenses } from "../../../db/schema";
import { movementOf } from "../../../contracts/ledger-movement";
import { getDb } from "../../queries/connection";
import { afterLedgerWrite, deleteLedgerEntryInTx, lockLedgerOwner, updateLedgerEntryInTx, type LedgerTx } from "../../services/ledger-writer";
import { purposeFromColumns } from "../../services/recording/saved-reading";
import type { CaptureOwner } from "./devices";

const WINDOW_DAYS = 3;
/** Rows the person wrote: typed, spoken, photographed, or a commitment's «دفعته». */
const TYPED = ["manual", "voice", "ai_parsed", "image"];

type Details = Record<string, unknown>;
type Metadata = { capture?: { details?: Details } & Record<string, unknown>; samePaymentOf?: unknown; samePending?: unknown; sameDeclined?: unknown } & Record<string, unknown>;

const metadataOf = (row: { parsedMetadata: unknown }) => (row.parsedMetadata ?? {}) as Metadata;

async function mark(tx: LedgerTx, owner: CaptureOwner, row: { id: number; parsedMetadata: unknown }, patch: Record<string, unknown>): Promise<void> {
  const metadata = metadataOf(row);
  const next = metadata.capture
    ? { ...metadata, capture: { ...metadata.capture, details: { ...metadata.capture.details, ...patch } } }
    : { ...metadata, ...patch };
  await tx.update(expenses).set({ parsedMetadata: next })
    .where(and(eq(expenses.id, row.id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType)));
}

const flagsOf = (row: { parsedMetadata: unknown }) => {
  const metadata = metadataOf(row);
  return (metadata.capture?.details ?? metadata) as { samePaymentOf?: unknown; samePending?: unknown; sameDeclined?: unknown };
};

/** After a captured payment is recorded, in the recording transaction: the one typed row it may repeat, asked about. */
export async function proposeSamePayment(tx: LedgerTx, owner: CaptureOwner, expenseId: number): Promise<void> {
  const own = (id: number) => and(eq(expenses.id, id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
  const [bank] = await tx.select().from(expenses).where(own(expenseId)).limit(1);
  if (!bank) return;
  const movement = movementOf(bank);
  if (!movement) return;
  const size = new Decimal(bank.amount).abs();
  const from = new Date(bank.date.getTime() - WINDOW_DAYS * 86_400_000);
  const to = new Date(bank.date.getTime() + WINDOW_DAYS * 86_400_000);
  const typed = await tx.select().from(expenses).where(and(
    eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), inArray(expenses.source, TYPED),
    isNull(expenses.businessId), gte(expenses.date, from), lte(expenses.date, to),
    or(eq(expenses.amount, size.toFixed(2)), eq(expenses.amount, size.negated().toFixed(2))),
    sql`JSON_EXTRACT(${expenses.parsedMetadata}, '$.capture') IS NULL`,
  )).limit(5);
  const same = typed.filter((row) => movementOf(row) === movement && flagsOf(row).samePaymentOf === undefined && flagsOf(row).sameDeclined !== true);
  if (same.length !== 1) return;
  await mark(tx, owner, bank, { samePaymentOf: same[0].id, samePending: true });
  await mark(tx, owner, same[0], { samePaymentOf: bank.id, samePending: true });
}

/** The person's answer, from the bank row or the typed one. */
export async function answerSamePayment(owner: CaptureOwner, expenseId: number, same: boolean): Promise<{ result: "merged" | "kept" | "answered"; keptId?: number }> {
  const outcome = await getDb().transaction(async (tx) => {
    await lockLedgerOwner(tx, owner, "NOT_FOUND");
    const own = (id: number) => and(eq(expenses.id, id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
    const [row] = await tx.select().from(expenses).where(own(expenseId)).limit(1).for("update");
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "العملية دي مش موجودة." });
    const flags = flagsOf(row);
    if (flags.samePending !== true || typeof flags.samePaymentOf !== "number") return { result: "answered" as const };
    const [other] = await tx.select().from(expenses).where(own(flags.samePaymentOf)).limit(1).for("update");
    if (!other || flagsOf(other).samePaymentOf !== row.id) {
      await mark(tx, owner, row, { samePending: false });
      return { result: "answered" as const };
    }
    const [bank, typed] = metadataOf(row).capture ? [row, other] : [other, row];
    if (!same) {
      for (const item of [bank, typed]) await mark(tx, owner, item, { samePending: false, sameDeclined: true });
      return { result: "kept" as const, keptId: bank.id };
    }
    // What the typed row paid toward a commitment, the bank's row pays now: the date stays paid.
    await tx.update(cashflowSettlements).set({ expenseId: bank.id }).where(and(
      eq(cashflowSettlements.userId, owner.userId), eq(cashflowSettlements.userType, owner.userType), eq(cashflowSettlements.expenseId, typed.id),
    ));
    // The person's own filing and person win over what the message suggested.
    const purpose = purposeFromColumns(typed);
    await updateLedgerEntryInTx(tx, owner, bank.id, {
      ...(purpose ? { purpose } : { category: typed.category, subCategory: typed.subCategory ?? undefined }),
      ...(typed.contactId && !bank.contactId ? { contactId: typed.contactId } : {}),
      captureCategoryResolved: true,
    });
    const [fresh] = await tx.select().from(expenses).where(own(bank.id)).limit(1);
    await mark(tx, owner, fresh, { samePending: false });
    await deleteLedgerEntryInTx(tx, owner, typed.id);
    return { result: "merged" as const, keptId: bank.id };
  });
  if (outcome.result !== "answered") await afterLedgerWrite(owner);
  return outcome;
}
