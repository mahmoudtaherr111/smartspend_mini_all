/**
 * Moves between the person's own accounts at two different banks or wallets (decision 0063). A bank message only
 * knows its own side: CIB says "sent 2,000 to Mahmoud", Vodafone Cash says "received 2,000 from Mahmoud". Read
 * alone, that is spending plus income, and both totals grow. No model can know that "Mahmoud" is the person, so the
 * code pairs the two legs and asks once: an outgoing and an incoming transfer of the same amount, at two different
 * sources or on two different accounts of one source (decision 0069), within an hour, both recorded. The sending leg
 * may be larger by an InstaPay fee the bank folded into it (0.1%, 0.5 to 20 pounds). "Yes" makes both one move left out of the totals, and remembers the name on
 * them as the person's own (`self_identity`), so the next one is filed so on its own. "No" is remembered too.
 *
 * The amounts are the principal: a fee the bank took is its own row. Nothing of a message's text is kept here.
 */
import Decimal from "decimal.js";
import { TRPCError } from "@trpc/server";
import { and, eq, gte, isNotNull, lte, ne, or } from "drizzle-orm";
import { captureEvents, captureMarkers, expenses } from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { afterLedgerWrite, lockLedgerOwner, updateLedgerEntryInTx, type LedgerTx } from "../../services/ledger-writer";
import type { CaptureOwner } from "./devices";

const PAIR_WINDOW_MS = 60 * 60_000;
const SELF_KIND = "self_identity";
const OPPOSITE: Record<string, string> = { transfer_out: "transfer_in", transfer_in: "transfer_out" };
const OWN_PURPOSE = { category: "own_money", sub: "between_accounts" };

/** Whether two legs carry one principal: the same amount, or the sending one larger by at most InstaPay's fee. */
export function samePrincipal(sent: Decimal, received: Decimal): boolean {
  const extra = sent.minus(received);
  if (extra.isZero()) return true;
  if (extra.isNegative()) return false;
  const fee = Decimal.min(20, Decimal.max(0.5, received.times(0.001)));
  return extra.lessThanOrEqualTo(fee.plus(0.01));
}

type Details = Record<string, unknown> & { memoryKey?: unknown; ownPairOf?: unknown; ownPairPending?: unknown; ownPairDeclined?: unknown };
type Metadata = { capture?: { details?: Details } & Record<string, unknown> } & Record<string, unknown>;

const detailsOf = (row: { parsedMetadata: unknown }): Details | undefined => (row.parsedMetadata as Metadata | null)?.capture?.details;
const personKey = (details: Details | undefined) =>
  typeof details?.memoryKey === "string" && details.memoryKey.startsWith("p:") && details.memoryKey.length <= 120 ? details.memoryKey : null;

/** The name or number on a payment is the person's own: they said so once. */
export async function isSelf(tx: LedgerTx, owner: CaptureOwner, memoryKey: string | null): Promise<boolean> {
  if (!memoryKey?.startsWith("p:")) return false;
  const [row] = await tx.select({ id: captureMarkers.id }).from(captureMarkers).where(and(
    eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, SELF_KIND), eq(captureMarkers.value, memoryKey),
  )).limit(1);
  return !!row;
}

async function setDetails(tx: LedgerTx, owner: CaptureOwner, row: { id: number; parsedMetadata: unknown }, patch: Details): Promise<void> {
  const metadata = (row.parsedMetadata ?? {}) as Metadata;
  if (!metadata.capture) return;
  await tx.update(expenses).set({ parsedMetadata: { ...metadata, capture: { ...metadata.capture, details: { ...metadata.capture.details, ...patch } } } })
    .where(and(eq(expenses.id, row.id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType)));
}

/**
 * After a transfer is recorded: when exactly one opposite leg of the same amount at another source was recorded
 * within the hour, both rows carry the question (`ownPairPending`). Runs in the recording transaction.
 */
export async function proposeOwnPair(
  tx: LedgerTx,
  owner: CaptureOwner,
  event: { id: number; kind: string; sourceSlug: string | null; walletId?: number | null; amount: string; amountEgp: string | null; occurredAt: Date },
  expenseId: number,
): Promise<void> {
  const opposite = OPPOSITE[event.kind];
  if (!opposite || !event.sourceSlug) return;
  const principal = new Decimal(event.amountEgp ?? event.amount);
  // Another source, or the same source on another of the person's accounts (two accounts at one bank).
  const elsewhere = event.walletId
    ? or(ne(captureEvents.sourceSlug, event.sourceSlug), and(isNotNull(captureEvents.walletId), ne(captureEvents.walletId, event.walletId)))
    : ne(captureEvents.sourceSlug, event.sourceSlug);
  const legs = await tx.select({ expenseId: captureEvents.expenseId, amount: captureEvents.amount, amountEgp: captureEvents.amountEgp }).from(captureEvents).where(and(
    eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType), eq(captureEvents.status, "recorded"),
    eq(captureEvents.kind, opposite), isNotNull(captureEvents.sourceSlug), elsewhere, isNotNull(captureEvents.expenseId),
    gte(captureEvents.occurredAt, new Date(event.occurredAt.getTime() - PAIR_WINDOW_MS)), lte(captureEvents.occurredAt, new Date(event.occurredAt.getTime() + PAIR_WINDOW_MS)),
  )).limit(10);
  const sending = event.kind === "transfer_out";
  const same = legs.filter((leg) => {
    const other = new Decimal(leg.amountEgp ?? leg.amount);
    return sending ? samePrincipal(principal, other) : samePrincipal(other, principal);
  });
  if (same.length !== 1) return;
  const ids = [expenseId, same[0].expenseId!];
  const rows = await Promise.all(ids.map(async (id) => (await tx.select().from(expenses)
    .where(and(eq(expenses.id, id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType))).limit(1))[0]));
  if (rows.some((row) => !row || detailsOf(row)?.ownPairDeclined === true || detailsOf(row)?.ownPairOf !== undefined
    || (row.parsedMetadata as { financial?: { kind?: string } } | null)?.financial?.kind === "own_transfer")) return;
  await setDetails(tx, owner, rows[0]!, { ownPairOf: rows[1]!.id, ownPairPending: true });
  await setDetails(tx, owner, rows[1]!, { ownPairOf: rows[0]!.id, ownPairPending: true });
}

/**
 * The person's answer for a pair. "Own": both rows become one move between their accounts (out of the totals, each
 * with the other's wallet), and the names on them are remembered as theirs. "Not own": both stay as they are and the
 * pair is never asked again.
 */
export async function answerOwnPair(owner: CaptureOwner, expenseId: number, own: boolean): Promise<{ result: "own" | "kept" | "answered" }> {
  const result = await getDb().transaction(async (tx) => {
    await lockLedgerOwner(tx, owner, "NOT_FOUND");
    const mine = (id: number) => and(eq(expenses.id, id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
    const [row] = await tx.select().from(expenses).where(mine(expenseId)).limit(1).for("update");
    if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "العملية دي مش موجودة." });
    const details = detailsOf(row);
    if (details?.ownPairPending !== true || typeof details.ownPairOf !== "number") return "answered" as const;
    const [other] = await tx.select().from(expenses).where(mine(details.ownPairOf)).limit(1).for("update");
    if (!other || detailsOf(other)?.ownPairOf !== row.id) {
      await setDetails(tx, owner, row, { ownPairPending: false });
      return "answered" as const;
    }
    if (!own) {
      for (const item of [row, other]) await setDetails(tx, owner, item, { ownPairPending: false, ownPairDeclined: true });
      return "kept" as const;
    }
    for (const [item, counter] of [[row, other], [other, row]] as const) {
      await updateLedgerEntryInTx(tx, owner, item.id, {
        movementKind: "own_transfer",
        purpose: OWN_PURPOSE,
        ...(counter.walletId && counter.walletId !== item.walletId ? { counterWalletId: counter.walletId } : {}),
        captureCategoryResolved: true,
      });
      const [fresh] = await tx.select().from(expenses).where(mine(item.id)).limit(1);
      await setDetails(tx, owner, fresh, { ownPairPending: false });
      const key = personKey(detailsOf(item));
      if (key) await tx.insert(captureMarkers).ignore().values({ userId: owner.userId, userType: owner.userType, kind: SELF_KIND, value: key });
    }
    return "own" as const;
  });
  if (result !== "answered") await afterLedgerWrite(owner);
  return { result };
}
