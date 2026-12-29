/**
 * The answer to «دي نفس العملية؟» (decision 0064): the person typed a payment («دفعت النت 300», or «دفعته» on a
 * commitment) and their bank's message recorded it too, in either order. `same-payment-question.ts` finds the two rows
 * and leaves the question (`samePending`) on both. "Yes" keeps the bank's row, the more exact one, and takes over what
 * the typed row knew: the commitment it paid, its chosen purpose, its person; then the typed row is deleted through the
 * ledger writer. "No" keeps both and is never asked again for that pair.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { cashflowSettlements, expenses } from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { afterLedgerWrite, deleteLedgerEntryInTx, lockLedgerOwner, updateLedgerEntryInTx } from "../../services/ledger-writer";
import { purposeFromColumns } from "../../services/recording/saved-reading";
import type { CaptureOwner } from "./devices";
import { markSamePayment as mark, metadataOf, samePaymentFlags as flagsOf } from "./same-payment-question";

/** Of the rows just saved, those a bank's message had recorded already: the saving screen asks about them. */
export async function samePaymentsOf(owner: CaptureOwner, ids: number[]): Promise<Array<{ expenseId: number; amount: number }>> {
  if (!ids.length) return [];
  const rows = await getDb().select({ id: expenses.id, amount: expenses.amount, parsedMetadata: expenses.parsedMetadata }).from(expenses)
    .where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), inArray(expenses.id, ids)));
  return rows.filter((row) => flagsOf(row).samePending === true).map((row) => ({ expenseId: row.id, amount: Math.abs(Number(row.amount)) }));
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
      await mark(tx, row, { samePending: false });
      return { result: "answered" as const };
    }
    const [bank, typed] = metadataOf(row).capture ? [row, other] : [other, row];
    if (!same) {
      for (const item of [bank, typed]) await mark(tx, item, { samePending: false, sameDeclined: true });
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
    }, { internal: true });
    const [fresh] = await tx.select().from(expenses).where(own(bank.id)).limit(1);
    await mark(tx, fresh, { samePending: false });
    await deleteLedgerEntryInTx(tx, owner, typed.id);
    return { result: "merged" as const, keptId: bank.id };
  });
  if (outcome.result !== "answered") await afterLedgerWrite(owner);
  return outcome;
}
