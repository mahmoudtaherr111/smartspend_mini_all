/**
 * Whether money taken out of a machine raises the person's cash (decision 0069). The first withdrawal a message
 * records asks once («عايز السحب يزوّد الكاش اللي معاك؟»); the answer is kept as `atm_cash` and applies to that
 * withdrawal and to every one still waiting for it. From then on the ledger writer moves each withdrawal between the
 * card or account and the cash account on its own; the person can change it from their cash account.
 */
import { and, eq, gte } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { expenses } from "../../../db/schema";
import { financialMovement } from "../../../contracts/ledger-movement";
import { getDb } from "../../queries/connection";
import { afterLedgerWrite, patchLedgerRowInTx, lockLedgerOwner, updateLedgerEntryInTx } from "../../services/ledger-writer";
import type { CaptureOwner } from "./devices";
import { cashAccountOf, setAtmCashSetting } from "./wallet-links";

type Metadata = { capture?: { details?: Record<string, unknown> } & Record<string, unknown> } & Record<string, unknown>;

const WAITING_DAYS = 90;

export async function answerAtmCash(owner: CaptureOwner, on: boolean): Promise<{ cashWalletId: number | null; applied: number }> {
  const result = await getDb().transaction(async (tx) => {
    await lockLedgerOwner(tx, owner, "NOT_FOUND");
    await setAtmCashSetting(tx, owner, on);
    const captured = await tx.select().from(expenses).where(and(
      eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), eq(expenses.source, "sms"),
      gte(expenses.date, new Date(Date.now() - WAITING_DAYS * 24 * 3600_000)),
    ));
    const waiting = captured.filter((row) => (row.parsedMetadata as Metadata | null)?.capture?.details?.atmChoicePending === true);
    const first = waiting.length ? new Date(Math.min(...waiting.map((row) => row.date.getTime()))) : new Date();
    const cash = on ? await cashAccountOf(tx, owner, true, first) : null;
    let applied = 0;
    for (const row of waiting) {
      // Still a cash move with no other account: a row the person changed since keeps what they chose.
      const financial = financialMovement(row);
      if (cash && row.walletId !== cash && financial?.kind === "cash_transfer" && !financial.counterWalletId) {
        await updateLedgerEntryInTx(tx, owner, row.id, { counterWalletId: cash }, { internal: true });
        applied++;
      }
      const [fresh] = await tx.select().from(expenses)
        .where(and(eq(expenses.id, row.id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType))).limit(1);
      const metadata = (fresh?.parsedMetadata ?? {}) as Metadata;
      if (!metadata.capture) continue;
      await patchLedgerRowInTx(tx, fresh, { parsedMetadata: { ...metadata, capture: { ...metadata.capture, details: { ...metadata.capture.details, atmChoicePending: false } } } });
    }
    return { cashWalletId: cash, applied };
  }).catch((error: unknown) => {
    if (error instanceof TRPCError) throw error;
    throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "ماقدرناش نحفظ اختيارك، جرّب تاني." });
  });
  // The cash account may be new even when no withdrawal waited for it.
  if (result.cashWalletId) await afterLedgerWrite(owner);
  return result;
}
