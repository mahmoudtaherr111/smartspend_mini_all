/**
 * Fee signals link only on an issuer-scoped bank reference and the exact declared EGP fee, within a day by the time the
 * phone received them: a late payment is dated by the day it states, its fee by receipt. Caller holds the owner lock.
 */
import { and, eq, gte, isNull, lte, ne } from "drizzle-orm";
import { captureEvents, expenses } from "../../../db/schema";
import { financialBucket } from "../../../contracts/ledger-movement";
import { isModelPromptVersion } from "./model-contract";
import { patchLedgerRowInTx, type LedgerTx } from "../../services/ledger-writer";
import type { CaptureOwner } from "./devices";
import type { SignalReading } from "./intake";

type Event = typeof captureEvents.$inferSelect;
/** A row the model path wrote (sms-v4 or later), whose fee and principal it split itself. */
const modelWritten = (details: Record<string, unknown>) => isModelPromptVersion(details.promptVersion);
const WINDOW = 24 * 3600_000;
const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function referenceScope(
  owner: CaptureOwner,
  reference: string,
  source: string,
  receivedAt: Date,
) {
  return and(
    eq(captureEvents.userId, owner.userId),
    eq(captureEvents.userType, owner.userType),
    eq(captureEvents.referenceHmac, reference),
    eq(captureEvents.sourceSlug, source),
    eq(captureEvents.status, "recorded"),
    gte(captureEvents.firstReceivedAt, new Date(receivedAt.getTime() - WINDOW)),
    lte(captureEvents.firstReceivedAt, new Date(receivedAt.getTime() + WINDOW)),
  );
}

/** A separately delivered fee already included in a recorded bundle. A deleted fee is not recreated. */
export async function declaredFeeParent(
  tx: LedgerTx,
  owner: CaptureOwner,
  reading: SignalReading,
  receivedAt: Date,
): Promise<Event | null> {
  const posting = reading.modelRead?.posting;
  if (
    reading.kind !== "fee" ||
    posting?.status !== "ready" ||
    Number(posting.feeEgp) !== 0 ||
    !reading.referenceHmac ||
    !reading.sourceSlug
  )
    return null;
  const rows = await tx
    .select({ event: captureEvents, metadata: expenses.parsedMetadata })
    .from(captureEvents)
    .innerJoin(
      expenses,
      and(
        eq(expenses.id, captureEvents.expenseId),
        eq(expenses.userId, owner.userId),
        eq(expenses.userType, owner.userType),
      ),
    )
    .where(
      and(
        referenceScope(
          owner,
          reading.referenceHmac,
          reading.sourceSlug,
          receivedAt,
        ),
        ne(captureEvents.kind, "fee"),
      ),
    )
    .limit(3);
  const matches = rows.filter((row) => {
    const details = object(object(object(row.metadata).capture).details);
    return (
      modelWritten(details) &&
      typeof details.feeEgp === "number" &&
      details.feeEgp > 0 &&
      details.feeEgp === Number(posting.principalEgp)
    );
  });
  return matches.length === 1 ? matches[0].event : null;
}

/** Fee arrived first: adopt the existing row, retaining amount/category/note edits, and give back its separate quota. */
export async function adoptEarlierFee(
  tx: LedgerTx,
  owner: CaptureOwner,
  parent: Event,
  reading: SignalReading,
  payment: { id: number; date: Date },
  feeEgp: number,
): Promise<{ adopted: boolean; quotaPeriod: string | null }> {
  if (
    !reading.modelRead ||
    !parent.referenceHmac ||
    !parent.sourceSlug ||
    feeEgp <= 0
  )
    return { adopted: false, quotaPeriod: null };
  const rows = await tx
    .select({ event: captureEvents, row: expenses })
    .from(captureEvents)
    .innerJoin(
      expenses,
      and(
        eq(expenses.id, captureEvents.expenseId),
        eq(expenses.userId, owner.userId),
        eq(expenses.userType, owner.userType),
      ),
    )
    .where(
      and(
        referenceScope(
          owner,
          parent.referenceHmac,
          parent.sourceSlug,
          parent.firstReceivedAt,
        ),
        eq(captureEvents.kind, "fee"),
        isNull(captureEvents.linkedEventId),
        eq(captureEvents.currency, "EGP"),
        eq(captureEvents.amount, String(feeEgp)),
      ),
    )
    .limit(3)
    .for("update");
  if (rows.length !== 1) return { adopted: false, quotaPeriod: null };
  const { event, row } = rows[0];
  const metadata = object(row.parsedMetadata),
    capture = object(metadata.capture),
    details = object(capture.details);
  if (
    !modelWritten(details) ||
    capture.eventId !== event.id ||
    financialBucket(row) !== "expense" ||
    Number(row.amount) < 0
  )
    return { adopted: false, quotaPeriod: null };
  // The fee is of the payment's day, unless the person dated it themselves.
  const late = payment.date < row.date && row.date.getTime() === event.occurredAt.getTime();
  await patchLedgerRowInTx(tx, row, {
    ...(late ? { date: payment.date } : {}),
    parentExpenseId: payment.id,
    clientRequestId: `cap:e${parent.id}:fee`,
    parsedMetadata: {
      ...metadata,
      capture: {
        ...capture,
        feeOfEventId: parent.id,
        parentExpenseId: payment.id,
        ...(late ? { receivedAt: event.firstReceivedAt.toISOString() } : {}),
      },
    },
  });
  await tx
    .update(captureEvents)
    .set({
      linkedEventId: parent.id,
      quotaPeriod: null,
      ...(parent.correctedAt && !event.correctedAt ? { correctedAt: parent.correctedAt } : {}),
    })
    .where(
      and(
        eq(captureEvents.id, event.id),
        eq(captureEvents.userId, owner.userId),
        eq(captureEvents.userType, owner.userType),
      ),
    );
  if (event.correctedAt && !parent.correctedAt) {
    await tx
      .update(captureEvents)
      .set({ correctedAt: event.correctedAt })
      .where(
        and(
          eq(captureEvents.id, parent.id),
          eq(captureEvents.userId, owner.userId),
          eq(captureEvents.userType, owner.userType),
          isNull(captureEvents.correctedAt),
        ),
      );
  }
  return { adopted: true, quotaPeriod: event.quotaPeriod };
}
