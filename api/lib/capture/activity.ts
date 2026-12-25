/** User-visible progress without exposing raw signals, private token maps, or pretending unresolved money was saved. */
import { and, desc, eq, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { captureAiJobs, captureEvents, captureSignals, expenses } from "../../../db/schema";
import { ledgerBundle, selectLedgerBundles } from "../../services/ledger-bundles";
import { getDb } from "../../queries/connection";
import type { CaptureOutcome } from "../../../contracts/capture-intake";
import type { CaptureOwner } from "./devices";

/** What the worker wrote when it put a job back: none of these is the message's fault, and each goes on by itself. */
const DELAYS: Record<string, string> = {
  financial_upgrade: "server_upgrade",
  disabled: "paused",
  consent: "needs_consent",
  configuration: "paused",
  unpriced: "paused",
  monthly_budget: "over_budget",
  daily_cap: "over_budget",
  daily_share: "over_budget",
  capacity: "retrying",
  failed: "retrying",
  error: "retrying",
  invalid_reply: "retrying",
};
/** Finished with no money moved. */
const NOTHING = new Set(["not_transaction", "declined", "on_hold", "user_ignored"]);
/** Finished without a reading, and nothing more will happen to it. */
const NO_EVENT = new Set([...NOTHING, "gone", "read", "recorded", "nothing_to_read"]);

/**
 * Where a message stands while it has no payment yet, from its job (`capture_ai_jobs`): one vocabulary for the
 * phone's answer (`contracts/capture-intake.ts`), the app's activity list and the notices. A job the worker is
 * reading, or one queued for the first time, is `reading`; one put back for a reason that is not the message's is
 * `delayed`; one that gave up is `failed`, and the person can type it.
 */
export function captureJobOutcome(job: { status: string; outcome: string | null }): CaptureOutcome {
  if (job.status === "done") {
    if (job.outcome && NOTHING.has(job.outcome)) return { state: "nothing", reason: job.outcome };
    return { state: "failed", reason: job.outcome?.startsWith("expired_") ? "expired" : "unreadable" };
  }
  const delay = job.outcome ? DELAYS[job.outcome] : undefined;
  return delay ? { state: "delayed", reason: delay } : { state: "reading" };
}

/** A message's sender in both languages: its bank's name, or the sender id as the phone gave it. */
function senderNames(name: unknown, sender: string | null): { ar: string; en: string } | null {
  const named = (typeof name === "string" ? JSON.parse(name) : name) as { ar?: string; en?: string } | null;
  if (named?.ar && named.en) return { ar: named.ar, en: named.en };
  return sender && sender !== "null" ? { ar: sender, en: sender } : null;
}

/** Payments waiting for the person that the app lists and `capture.pending` describes, newest first. */
export const PENDING_MAX = 50;

/** The newest messages, and every payment still waiting for the person's answer however old it is. */
export async function captureActivity(owner: CaptureOwner, limit = 30) {
  const size = Math.min(50, Math.max(1, limit));
  const mine = and(eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType));
  const columns = {
    id: captureEvents.id,
    expenseId: captureEvents.expenseId,
    status: captureEvents.status,
    autoRecorded: captureEvents.autoRecorded,
    kind: captureEvents.kind,
    source: captureEvents.sourceSlug,
    amountEgp: captureEvents.amountEgp,
    at: captureEvents.createdAt,
  };
  // Each of these reads what it shows by an index of its own, however many messages the person has had.
  const [newest, unanswered, jobs] = await Promise.all([
    getDb().select(columns).from(captureEvents, { forceIndex: "capture_events_user_idx" })
      .where(and(mine, or(ne(captureEvents.kind, "fee"), isNull(captureEvents.linkedEventId))))
      .orderBy(desc(captureEvents.id)).limit(size),
    getDb().select(columns).from(captureEvents)
      .where(and(mine, eq(captureEvents.status, "review")))
      .orderBy(desc(captureEvents.createdAt)).limit(PENDING_MAX),
    getDb()
      .select({
        id: captureAiJobs.id,
        status: captureAiJobs.status,
        outcome: captureAiJobs.outcome,
        at: captureAiJobs.createdAt,
        // When the phone received it and who sent it: what a person needs to find a message nobody could read.
        receivedAt: captureSignals.receivedAt,
        source: captureSignals.sourceSlug,
        sourceName: sql<unknown>`JSON_EXTRACT(${captureSignals.reading}, '$.sourceName')`,
        sender: sql<string | null>`JSON_UNQUOTE(JSON_EXTRACT(${captureSignals.reading}, '$.sender'))`,
      })
      .from(captureAiJobs, { forceIndex: "capture_ai_jobs_user_outcome_idx" })
      .leftJoin(captureSignals, and(eq(captureSignals.id, captureAiJobs.signalId), eq(captureSignals.userId, captureAiJobs.userId), eq(captureSignals.userType, captureAiJobs.userType)))
      .where(
        and(
          eq(captureAiJobs.userId, owner.userId),
          eq(captureAiJobs.userType, owner.userType),
          isNull(captureAiJobs.eventId),
          or(
            eq(captureAiJobs.status, "queued"),
            eq(captureAiJobs.status, "running"),
            and(
              eq(captureAiJobs.status, "done"),
              // Finished with nothing to show: no money moved (declined, held, not a transaction) or nothing left.
              notInArray(captureAiJobs.outcome, [...NO_EVENT]),
            ),
          ),
        ),
      )
      .orderBy(desc(captureAiJobs.id))
      .limit(size),
  ]);
  const listed = new Set(newest.map((event) => event.id));
  const events = [...newest, ...unanswered.filter((event) => !listed.has(event.id))];
  const ids = events.filter((event) => event.status === "recorded" && event.expenseId !== null).map((event) => event.expenseId!);
  const entries = ids.length ? await selectLedgerBundles(getDb())
    .where(and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType), inArray(expenses.id, ids))) : [];
  const current = new Map(entries.map(({ entry, fee }) => [entry.id, ledgerBundle(entry, fee)]));
  const items = [
    ...events.map((event) => ({
      key: `event:${event.id}`,
      eventId: event.id,
      expenseId: event.expenseId,
      canUndo: event.status === "recorded" && event.autoRecorded && current.has(event.expenseId ?? 0),
      title: current.get(event.expenseId ?? 0)?.description ?? null,
      // The card or wallet it landed on: the app's short notice opens that wallet's page.
      walletId: current.get(event.expenseId ?? 0)?.walletId ?? null,
      // Saved without knowing what it was for: the app marks it «حدد التصنيف» and opens the transaction on a tap.
      needsPurpose: current.get(event.expenseId ?? 0)?.needsPurpose ?? false,
      // Its wallet could not be told: «من أنهي حساب؟» (decision 0063).
      needsWallet: current.get(event.expenseId ?? 0)?.needsWallet ?? false,
      needsOwnPair: current.get(event.expenseId ?? 0)?.needsOwnPair ?? false,
      needsSameCheck: current.get(event.expenseId ?? 0)?.needsSameCheck ?? false,
      state:
        event.status === "recorded"
          ? ("recorded" as const)
          : event.status === "held"
            ? ("held" as const)
            : event.status === "waiting"
              ? ("waiting" as const)
              : ["deleted", "dismissed"].includes(event.status)
                ? ("removed" as const)
                : ("review" as const),
      reason: event.status === "waiting" ? "duplicate_evidence" : null,
      source: event.source,
      sourceName: null as { ar: string; en: string } | null,
      kind: event.kind,
      amountEgp: current.has(event.expenseId ?? 0) ? Math.abs(Number(current.get(event.expenseId!)!.bundle?.totalAmount ?? current.get(event.expenseId!)!.amount)) : event.amountEgp === null ? null : Number(event.amountEgp),
      at: event.at,
    })),
    ...jobs
      .filter((job) => job.status !== "done" || !NO_EVENT.has(job.outcome ?? ""))
      .map((job) => {
        const outcome = captureJobOutcome(job);
        return {
        key: `job:${job.id}`,
        eventId: null,
        expenseId: null,
        canUndo: false,
        title: null,
        walletId: null,
        needsPurpose: false,
        needsWallet: false,
        needsOwnPair: false,
        needsSameCheck: false,
        // `processing` is what builds before the outcome states read as "reading"; they show any other state as
        // waiting.
        state: outcome.state === "reading" ? ("processing" as const) : outcome.state === "delayed" ? ("delayed" as const) : ("failed" as const),
        reason: outcome.reason ?? null,
        source: job.source,
        sourceName: senderNames(job.sourceName, job.sender),
        kind: null,
        amountEgp: null,
        at: job.receivedAt ?? job.at,
      };
      }),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime());
  return items.filter((item, index) => index < size || item.state === "review");
}
