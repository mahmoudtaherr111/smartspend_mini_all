/**
 * The model reads every captured message (decision 0049). The intake keeps a signal sealed with a job
 * (`capture_ai_jobs`) and answers the phone `queued`; this worker claims the job with a lease, asks the model outside
 * any transaction (`model-reader.ts`), then places the reading under the user's lock: recorded on its own when it is
 * complete, kept for the user's answer when something is missing, nothing at all when no money moved. The notice it
 * leaves is fetched by the phone (`GET /api/capture/v1/notices`) and acknowledged once shown.
 *
 * A provider that fails is tried again with a growing pause, up to an hour, for as long as the message is kept. A wait that
 * is not the model's doing (the ledger upgrade, the admin's switch, a budget, a busy route) gives back the attempt it
 * did not use, so only real model tries count toward giving up. The request that queued a job wakes the worker in its
 * own process, and a batch of one signal is read before its answer (`readSignalNow`); the person opening the app
 * brings their waiting messages forward (`nudgeCaptureJobs`); a protected job every minute picks up what a restart or
 * a lost lease left (`api/boot.ts`).
 */
import { and, asc, count, desc, eq, gt, inArray, isNotNull, isNull, like, lt, lte, ne, or, sql } from "drizzle-orm";
import { captureAiJobs, captureEvents, captureSignals, localUsers, users } from "../../../db/schema";
import { planNumber } from "../../../contracts/plan-features";
import { CAPTURE_INLINE_READ_MS, type CaptureNotice, type CaptureNoticesResponse, type CaptureSignalResult } from "../../../contracts/capture-intake";
import { getDb } from "../../queries/connection";
import { afterLedgerWrite, type LedgerTx } from "../../services/ledger-writer";
import { createLogger } from "../log";
import { createRateLimiter } from "../rate-limit";
import { asciiDigits } from "../anonymizer";
import { getSystemSettings } from "../settings-cache";
import { secondsToNextBusinessDay } from "./access";
import { readingConsentOf } from "./consent";
import { readsOfDay } from "./admission";
import { keepCaptureSample } from "./samples";
import type { CaptureDevice } from "./devices";
import { autoPolicyOf, headOfMessage, lockCaptureUser, noteWalletBalance, placeSignal, startIntakeRun, type SignalReading } from "./intake";
import { ignoredCardOf, noteIgnoreHit } from "./markers";
import { openCaptureText } from "./vault";
import { captureDailyReads, readCaptureWithModel } from "./model-reader";
import { captureHmac, merchantKey } from "./memory";
import type { PreparedCaptureText } from "./privacy";
import { CAPTURE_PROMPT_VERSION, ledgerKindOf, type CaptureFacts, type CapturePostingProposal } from "./model-contract";
import { ownInstrument } from "./instruments";
import { statedMoment } from "./stated-moment";
import { matchCapturedNow } from "../../services/coach/reminders";
import { captureJobOutcome } from "./activity";

const log = createLogger("capture-ai-queue");

/** Longer than one model call with its fallbacks (each route has 20 seconds). */
const LEASE_MS = 90_000;
/** Jobs read at the same time in one process. */
const PER_PROCESS = 3;
/** Jobs one wake reads before it stops, so a backlog never keeps a request's process busy for long. */
const PER_WAKE = 25;
/** A reply that failed its checks on every route is asked again this many times before the job gives up. */
const INVALID_ATTEMPTS = 3;

type Job = typeof captureAiJobs.$inferSelect;

/** The card or account digits the reading goes on with: the model's answer, or intake's when the model gave none. */
function ownSuffixes(stored: SignalReading, facts: CaptureFacts, text: PreparedCaptureText): Pick<SignalReading, "cardSuffix" | "accountSuffix"> {
  const own = ownInstrument(text, facts);
  const answered = facts.ownAccount !== undefined;
  return {
    cardSuffix: own?.kind === "card" ? own.suffix : answered ? null : stored.cardSuffix,
    accountSuffix: own?.kind === "account" ? own.suffix : answered ? null : stored.accountSuffix,
  };
}

/** Kinds whose message may state another payment's day (the purchase given back) or a due day, not when the money moved. */
const NAMES_ANOTHER_DAY = new Set<string>(["refund", "reversal", "installment", "bill_payment", "card_payment", "fee", "interest", "cashback"]);

/**
 * The model's facts as the reading the intake places. Kind, direction, amounts, party and category come from the
 * model; the card or account that paid, and the person's identity, from the private markers kept on the server; the day from the
 * date the message states, when it came late.
 */
export function readingFromModel(stored: SignalReading, facts: CaptureFacts, posting: CapturePostingProposal, text: PreparedCaptureText): SignalReading | null {
  if (facts.status !== "completed" || !facts.amount || !stored.modelRead) return null;
  if (posting.status !== "ready" && posting.status !== "waiting") return null;
  const kind = ledgerKindOf(facts);
  const isMarker = facts.party?.startsWith("[") === true;
  const identity = isMarker ? text.localValue(facts.party!) : null;
  const isPhone = facts.party?.startsWith("[PHONE_") === true;
  const digits = isPhone ? asciiDigits(identity ?? "").replace(/\D/g, "") : null;
  const phone = digits?.startsWith("0020") ? `0${digits.slice(4)}` : digits?.startsWith("20") ? `0${digits.slice(2)}` : digits;
  const name = isPhone ? null : isMarker ? identity : facts.party;
  const identityKey = isPhone ? (phone?.length === 11 && !/[*xX•]/u.test(identity ?? "") ? phone : null) : name;
  const partyType = facts.partyType === "own_account" ? "own_account" : facts.partyType;
  const ready = posting.status === "ready";
  const stated = NAMES_ANOTHER_DAY.has(kind) ? null : statedMoment(text.text, new Date(stored.occurredAt));
  return {
    ...stored,
    ...(stated ? { occurredAt: stated.at.toISOString(), timeFromMessage: stated.withTime } : {}),
    readBy: "model",
    readerVersion: `model:${CAPTURE_PROMPT_VERSION}`,
    kind,
    direction: facts.flow,
    confidence: ready ? "likely" : "unsure",
    ...ownSuffixes(stored, facts, text),
    amount: { value: facts.amount.value, currency: facts.amount.currency },
    amountEgp: facts.egp ? { value: facts.egp.value, currency: "EGP" } : null,
    fee: facts.fee ? { value: facts.fee.value, currency: "EGP" } : null,
    balanceAfter: facts.balance ? { value: facts.balance.value, currency: facts.balance.currency } : null,
    currencyInferred: false,
    missing: ready ? [] : [posting.reason],
    counterparty: name || isPhone || partyType === "own_account" ? {
      type: partyType,
      name,
      phoneTail: digits?.slice(-4) ?? null,
      ipa: null,
      merchantKey: partyType === "merchant" && name ? merchantKey(name) : null,
      ...(partyType === "person" && identityKey ? { identityHmac: captureHmac("person", identityKey.trim().replace(/\s+/g, " ").toLowerCase()) } : {}),
      ...(partyType === "person" && identityKey ? { identityKind: isPhone ? "phone" as const : "name" as const } : {}),
    } : null,
    modelRead: { ...stored.modelRead, envelope: "", facts, posting },
  };
}

let running = 0;

function wakeOne(maximum: number): void {
  if (running >= maximum) return;
  running++;
  setImmediate(() => {
    void drainCaptureModel(PER_WAKE)
      .catch((err) => log.error({ err, event: "capture.ai.drain_failed" }, "Capture model queue stopped"))
      .finally(() => { running--; });
  });
}

/** Starts reading in this process, up to a few jobs at a time. Safe to call often. */
export function wakeCaptureModel(): void {
  while (running < PER_PROCESS) {
    wakeOne(PER_PROCESS);
  }
}

/** Reads due jobs until none is left or `max` were read; returns how many were read. */
export async function drainCaptureModel(max = PER_WAKE, now = () => new Date()): Promise<number> {
  let done = 0;
  while (done < max) {
    const job = await claimJob(now());
    if (!job) break;
    await readJob(job).catch(async (err) => {
      log.error({ err, event: "capture.ai.job_failed", jobId: job.id }, "Capture model job failed");
      await defer(job, "error", backoff(job));
    });
    done++;
  }
  return done;
}

/** MySQL picked this transaction as a deadlock victim or it waited too long for a row lock: safe to try again. */
function lockConflict(err: unknown): boolean {
  for (let cause: unknown = err, depth = 0; cause && depth < 4; cause = (cause as { cause?: unknown }).cause, depth++) {
    const code = (cause as { code?: unknown }).code;
    if (code === "ER_LOCK_DEADLOCK" || code === "ER_LOCK_WAIT_TIMEOUT") return true;
  }
  return false;
}

/**
 * Several drains run at once (this process's wakers, other replicas). Two claims can still deadlock on the queue's
 * index even with SKIP LOCKED: the loser retries, and after three tries leaves the job to the next drain.
 */
async function claimJob(now: Date, jobId?: number): Promise<Job | null> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await getDb().transaction((tx) => takeDueJob(tx, now, jobId));
    } catch (err) {
      if (!lockConflict(err)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 20 + Math.random() * 80 * (attempt + 1)));
    }
  }
  return null;
}

/**
 * A job whose lease ran out, else the oldest due one, taken with a lease so no other process reads it. With `jobId`,
 * only that job, and only while it is due. Each step reads and locks the one row it takes, however long the queue is,
 * so several readers take several jobs at once: the few running jobs are looked at without a lock, and the queue is
 * walked in the order of its index.
 */
export async function takeDueJob(tx: LedgerTx, now: Date, jobId?: number): Promise<Job | null> {
  const waiting = and(eq(captureAiJobs.status, "queued"), lte(captureAiJobs.nextAt, now));
  const abandoned = and(eq(captureAiJobs.status, "running"), lt(captureAiJobs.leaseUntil, now));
  const one = async (id: number, due: typeof waiting): Promise<Job | null> => {
    const [row] = await tx.select().from(captureAiJobs).where(and(eq(captureAiJobs.id, id), due)).for("update", { skipLocked: true });
    return row ?? null;
  };
  let job: Job | null = null;
  if (jobId !== undefined) {
    job = await one(jobId, or(waiting, abandoned));
  } else {
    const [left] = await tx.select({ id: captureAiJobs.id }).from(captureAiJobs, { forceIndex: "capture_ai_jobs_due_idx" }).where(abandoned).orderBy(asc(captureAiJobs.nextAt)).limit(1);
    if (left) job = await one(left.id, abandoned);
    if (!job) {
      [job = null] = await tx.select().from(captureAiJobs, { forceIndex: "capture_ai_jobs_due_idx" })
        .where(waiting).orderBy(asc(captureAiJobs.nextAt)).limit(1).for("update", { skipLocked: true });
    }
  }
  if (!job) return null;
  const claimed = { ...job, status: "running", attempts: job.attempts + 1, leaseUntil: new Date(now.getTime() + LEASE_MS) };
  await tx
    .update(captureAiJobs)
    .set({ status: claimed.status, attempts: claimed.attempts, leaseUntil: claimed.leaseUntil })
    .where(eq(captureAiJobs.id, job.id));
  return claimed;
}

async function finish(job: Job, outcome: string): Promise<void> {
  await getDb()
    .update(captureAiJobs)
    .set({ status: "done", outcome: outcome.slice(0, 32), leaseUntil: null })
    .where(and(eq(captureAiJobs.id, job.id), eq(captureAiJobs.attempts, job.attempts)));
}

/** Finished without a reading though the message may still be read. */
const givenUp = and(eq(captureAiJobs.status, "done"), or(like(captureAiJobs.outcome, "expired\\_%"), eq(captureAiJobs.outcome, "invalid_reply")));

/** 30 s, 1 min, 2 min … up to an hour. */
function backoff(job: Job): number {
  return Math.min(3600_000, 30_000 * Math.pow(2, Math.min(Math.max(job.attempts - 1, 0), 7)));
}

/** Waits that are not a try of the model: the attempt the claim counted is given back. */
const NOT_A_TRY = new Set(["consent", "disabled", "financial_upgrade", "capacity", "daily_cap", "daily_share", "monthly_budget", "configuration", "unpriced"]);

/** The attempts a job keeps when it is put back for `reason`. */
export function attemptsAfterDefer(attempts: number, reason: string): number {
  return NOT_A_TRY.has(reason) ? Math.max(attempts - 1, 0) : attempts;
}

/**
 * How long a message is tried, whatever held it back. Its sealed text is kept 30 days (`data-retention-job.ts`): the
 * last two are for the person to see who sent it and when, and for the admin to have it read again.
 */
const KEEP_TRYING_MS = 28 * 24 * 3600_000;

/** Waits and tries again, until the message is too old to be kept. */
async function defer(job: Job, reason: string, waitMs: number): Promise<void> {
  if (Date.now() - job.createdAt.getTime() >= KEEP_TRYING_MS) return finish(job, `expired_${reason}`);
  await putBack(getDb(), job, reason, waitMs);
}

async function putBack(db: Pick<LedgerTx, "update">, job: Job, reason: string, waitMs: number): Promise<void> {
  await db.update(captureAiJobs).set({ status: "queued", outcome: reason.slice(0, 32), attempts: attemptsAfterDefer(job.attempts, reason),
    nextAt: new Date(Date.now() + waitMs), leaseUntil: null })
    .where(and(eq(captureAiJobs.id, job.id), eq(captureAiJobs.attempts, job.attempts), eq(captureAiJobs.status, "running")));
}

/** Messages one press of "read again" puts back. */
export const READ_AGAIN_MAX = 2000;

/**
 * Puts the messages that were given up (nobody answered in time, or no reply passed its checks) back in the queue,
 * while their sealed text is still here. Each is marked `readAgain`: the person was told to type it, so its row may
 * repeat one dated any day since (`same-payment-question.ts`). Returns how many.
 */
export async function readGivenUpAgain(limit = READ_AGAIN_MAX): Promise<number> {
  const rows = await getDb().select({ id: captureAiJobs.id, signalId: captureAiJobs.signalId }).from(captureAiJobs)
    .innerJoin(captureSignals, and(eq(captureSignals.id, captureAiJobs.signalId), eq(captureSignals.userId, captureAiJobs.userId), eq(captureSignals.userType, captureAiJobs.userType)))
    .where(and(givenUp, isNull(captureAiJobs.eventId)))
    .orderBy(desc(captureAiJobs.id)).limit(limit);
  if (!rows.length) return 0;
  await getDb().update(captureSignals).set({ reading: sql`JSON_SET(${captureSignals.reading}, '$.readAgain', TRUE)` })
    .where(inArray(captureSignals.id, rows.map((row) => row.signalId)));
  const [result] = await getDb().update(captureAiJobs).set({ status: "queued", outcome: null, attempts: 0, nextAt: new Date(), leaseUntil: null })
    .where(and(inArray(captureAiJobs.id, rows.map((row) => row.id)), givenUp));
  wakeCaptureModel();
  return Number((result as { affectedRows?: number }).affectedRows ?? 0);
}

/** Deletes the job and its signal: the user took back a consent or left. */
async function forget(tx: LedgerTx, job: Job, signalId: number): Promise<void> {
  await tx.delete(captureAiJobs).where(and(eq(captureAiJobs.id, job.id), eq(captureAiJobs.userId, job.userId), eq(captureAiJobs.userType, job.userType)));
  await tx.delete(captureSignals).where(and(eq(captureSignals.id, signalId), eq(captureSignals.userId, job.userId), eq(captureSignals.userType, job.userType)));
}

async function readJob(job: Job): Promise<void> {
  const owner = { userId: job.userId, userType: job.userType };
  const [signal] = await getDb()
    .select()
    .from(captureSignals)
    .where(and(eq(captureSignals.id, job.signalId), eq(captureSignals.userId, owner.userId), eq(captureSignals.userType, owner.userType)));
  if (!signal) return finish(job, "gone");
  const stored = signal.reading as SignalReading;
  if (!stored.modelRead?.envelope) return finish(job, "nothing_to_read");

  const consent = await readingConsentOf(owner);
  // A new text was published and the person has not answered it: the message waits for them, as it does on the phone.
  if (consent === "waiting") return defer(job, "consent", 3600_000);
  if (consent === "no") {
    await getDb().transaction(async (tx) => { await lockCaptureUser(tx, owner); await forget(tx, job, signal.id); });
    return;
  }
  const account = owner.userType === "oauth" ? users : localUsers;
  const [user] = await getDb().select({ plan: account.plan }).from(account).where(eq(account.id, owner.userId));
  if (!user) return finish(job, "gone");
  const controls = await getSystemSettings();
  // A source the admin paused is still read; its payments wait for the user's answer instead of being recorded.
  if (controls.capture_enabled === "false") return defer(job, "disabled", 3600_000);
  // The ledger's two-kind cutover (decision 0045) runs before any automatic write; boot runs it on a clean ledger.
  if (controls.capture_financial_version !== "cashflow-v1") return defer(job, "financial_upgrade", 600_000);
  const text = openCaptureText(stored.modelRead.envelope, signal.textRedacted ?? "", {
    ...owner, userType: owner.userType as "oauth" | "local", deviceId: job.deviceId, clientSignalId: signal.clientSignalId,
  });
  if (!text) return finish(job, "redaction_failed");

  const result = await readCaptureWithModel(text, { ...owner, userType: owner.userType as "oauth" | "local", plan: user.plan, sender: stored.sender ?? null,
    signalId: signal.id, imported: stored.imported === true });
  if (result.outcome !== "read") {
    if (result.outcome === "gone") return finish(job, "gone");
    if (result.outcome === "invalid_reply") return job.attempts >= INVALID_ATTEMPTS ? finish(job, "invalid_reply") : defer(job, "invalid_reply", 60_000);
    if (result.outcome === "capacity") return defer(job, "capacity", 5000);
    if (result.outcome === "failed") return defer(job, "failed", backoff(job));
    // The person's own day is used up: tomorrow's readings start over the first hour, not all at midnight.
    if (result.outcome === "daily_share") return defer(job, "daily_share", secondsToNextBusinessDay() * 1000 + Math.floor(Math.random() * 3600_000));
    return defer(job, result.outcome, 3600_000);
  }

  const facts = result.check.facts;
  const sample = (eventId: number | null, posting: CapturePostingProposal) => ({
    signalId: signal.id, eventId, sourceSlug: signal.sourceSlug, channel: signal.channel, text: text.text, textHmac: signal.textHmac,
    promptVersion: CAPTURE_PROMPT_VERSION, provider: result.provider, model: result.model, facts, posting, receivedAt: signal.receivedAt,
  });
  const reading = readingFromModel(stored, facts, result.proposal, text);
  const device: CaptureDevice = { ...owner, deviceId: job.deviceId };
  const run = await startIntakeRun(device, job.lang === "en" ? "en" : "ar");

  if (!reading) {
    // No money moved (declined, on hold, a code, an offer, a balance): nothing is recorded, a balance still moves
    // the one wallet whose last digits the message names.
    await getDb().transaction(async (tx) => {
      await lockCaptureUser(tx, owner);
      const [lease] = await tx.select().from(captureAiJobs).where(and(eq(captureAiJobs.id, job.id), eq(captureAiJobs.userId, owner.userId), eq(captureAiJobs.userType, owner.userType))).for("update");
      if (!lease || lease.status !== "running" || lease.attempts !== job.attempts) return;
      const fresh = await readingConsentOf(owner, tx);
      if (fresh !== "yes") return fresh === "no" ? forget(tx, job, signal.id) : putBack(tx, job, "consent", 3600_000);
      const kept: SignalReading = { ...stored, ...ownSuffixes(stored, facts, text), modelRead: { envelope: "", facts, posting: result.proposal, model: result.model, provider: result.provider } };
      if (facts.status === "not_transaction" && facts.balance && (kept.cardSuffix || kept.accountSuffix || kept.markedWalletId)) {
        await noteWalletBalance(run, { ...kept, balanceAfter: { value: facts.balance.value, currency: facts.balance.currency } }, signal.receivedAt, tx);
      }
      await tx.update(captureSignals).set({ reading: kept })
        .where(and(eq(captureSignals.id, signal.id), eq(captureSignals.userId, owner.userId), eq(captureSignals.userType, owner.userType)));
      await tx.update(captureAiJobs).set({ status: "done", leaseUntil: null,
        outcome: result.proposal.status === "no_posting" ? { none: "not_transaction", failed: "declined", held: "on_hold" }[result.proposal.state] : result.proposal.status })
        .where(eq(captureAiJobs.id, job.id));
      await keepCaptureSample(tx, owner, sample(null, result.proposal));
    });
    if (run.wrote) await afterLedgerWrite(owner);
    return;
  }

  let recordedEventId: number | null = null;
  await getDb().transaction(async (tx) => {
    await lockCaptureUser(tx, owner);
    const [lease] = await tx.select().from(captureAiJobs).where(and(eq(captureAiJobs.id, job.id), eq(captureAiJobs.userId, owner.userId), eq(captureAiJobs.userType, owner.userType))).for("update");
    if (!lease || lease.status !== "running" || lease.attempts !== job.attempts) return;
    const [stillAlive] = await tx.select({ id: account.id, plan: account.plan }).from(account).where(eq(account.id, owner.userId));
    const freshConsent = await readingConsentOf(owner, tx);
    if (!stillAlive || freshConsent === "no") return forget(tx, job, signal.id);
    if (freshConsent === "waiting") return putBack(tx, job, "consent", 3600_000);
    // The admin's switches are read again under a share lock: a pause set during the model call wins.
    const fresh = await getSystemSettings(tx, { keys: ["capture_enabled", "capture_paused_sources", "capture_daily_question_notices", "capture_monthly_limit_free", "capture_monthly_limit_pro", "capture_monthly_limit_ultra"], lock: true });
    if (fresh.capture_enabled === "false") return putBack(tx, job, "disabled", 3600_000);
    run.policy = autoPolicyOf(fresh);
    run.limit = planNumber(fresh, stillAlive.plan, "capture_monthly_limit");
    // A card the person said is not theirs (decision 0084), now that the side the money moved on is known: nothing
    // of the message is kept, and nothing is recorded.
    const ignored = ignoredCardOf(run.ignore, headOfMessage(run, signal.sourceSlug, stored.sender), reading.cardSuffix ?? reading.accountSuffix);
    if (ignored) {
      await tx.delete(captureSignals).where(and(eq(captureSignals.id, signal.id), eq(captureSignals.userId, owner.userId), eq(captureSignals.userType, owner.userType)));
      await tx.update(captureAiJobs).set({ status: "done", outcome: "user_ignored", leaseUntil: null, notice: null, noticeDeliveredAt: new Date() })
        .where(eq(captureAiJobs.id, job.id));
      await noteIgnoreHit(owner, ignored, new Date(), tx);
      return;
    }
    reading.modelRead = { ...reading.modelRead!, model: result.model, provider: result.provider };
    const placed = await placeSignal(tx, run, { signalId: signal.id, clientSignalId: signal.clientSignalId, channel: signal.channel, sourceSlug: signal.sourceSlug,
      textHmac: signal.textHmac, receivedAt: signal.receivedAt, reading });
    await tx.update(captureAiJobs).set({
      status: "done", outcome: placed.result === "recorded" ? "recorded" : (placed.reason ?? placed.result).slice(0, 32), leaseUntil: null, eventId: placed.eventId ?? null,
      // An imported past message is recorded quietly: dozens of old notices on the phone would help nobody.
      notice: stored.imported ? null : placed.notice ?? null, noticeDeliveredAt: placed.notice && !stored.imported ? null : new Date(),
    }).where(eq(captureAiJobs.id, job.id));
    await keepCaptureSample(tx, owner, sample(placed.eventId ?? null, result.proposal));
    if (placed.result === "recorded" && placed.eventId) recordedEventId = placed.eventId;
  });
  if (run.wrote) await afterLedgerWrite(owner, { spending: run.spentAny });
  if (recordedEventId) await linkCommitmentNow(job, owner, user.plan, recordedEventId);
  log.info({ event: "capture.ai.placed", userId: owner.userId, jobId: job.id, posting: result.proposal.status, provider: result.provider }, "Capture model job placed");
}

/**
 * Reads one signal the phone just sent before its answer, when the model is quick: the iPhone's Shortcut cannot ask
 * again later, so this is how it learns what became of the message. Claims that signal's job with the worker's lease
 * (a job another reader holds is left to it), and waits up to `deadlineMs`; past it, the reading goes on and the
 * answer says `reading`. A notice returned here is marked delivered, so `GET /notices` does not show it twice.
 * Null when the signal has no job to read.
 */
export async function readSignalNow(device: CaptureDevice, clientSignalId: string, deadlineMs = CAPTURE_INLINE_READ_MS): Promise<CaptureSignalResult | null> {
  const [found] = await getDb()
    .select({ jobId: captureAiJobs.id })
    .from(captureAiJobs)
    .innerJoin(captureSignals, eq(captureSignals.id, captureAiJobs.signalId))
    .where(and(
      eq(captureSignals.userId, device.userId), eq(captureSignals.userType, device.userType), eq(captureSignals.clientSignalId, clientSignalId),
      eq(captureAiJobs.userId, device.userId), eq(captureAiJobs.userType, device.userType),
    ))
    .limit(1);
  if (!found) return null;
  const job = await claimJob(new Date(), found.jobId);
  if (!job) return answerOfJob(device, clientSignalId, found.jobId);
  const reading = readJob(job).catch(async (err) => {
    log.error({ err, event: "capture.ai.job_failed", jobId: job.id }, "Capture model job failed");
    await defer(job, "error", backoff(job));
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const finished = await Promise.race([
    reading.then(() => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), deadlineMs); }),
  ]);
  clearTimeout(timer);
  if (!finished) return { id: clientSignalId, result: "queued", outcome: { state: "reading" } };
  return answerOfJob(device, clientSignalId, found.jobId);
}

/** What became of one signal's job, as the phone's answer; its notice is taken (marked delivered) when it has one. */
async function answerOfJob(device: CaptureDevice, clientSignalId: string, jobId: number): Promise<CaptureSignalResult> {
  const mine = and(eq(captureAiJobs.id, jobId), eq(captureAiJobs.userId, device.userId), eq(captureAiJobs.userType, device.userType));
  const [job] = await getDb()
    .select({ status: captureAiJobs.status, outcome: captureAiJobs.outcome, eventId: captureAiJobs.eventId, notice: captureAiJobs.notice, delivered: captureAiJobs.noticeDeliveredAt })
    .from(captureAiJobs)
    .where(mine);
  if (!job) return { id: clientSignalId, result: "queued", outcome: { state: "reading" } };
  if (job.status !== "done" || job.eventId === null) {
    const outcome = job.status === "running" ? { state: "reading" as const } : captureJobOutcome(job);
    return { id: clientSignalId, result: outcome.state === "nothing" ? "ignored" : "queued", ...(outcome.reason ? { reason: outcome.reason } : {}), outcome };
  }
  const [event] = await getDb()
    .select({ status: captureEvents.status })
    .from(captureEvents)
    .where(and(eq(captureEvents.id, job.eventId), eq(captureEvents.userId, device.userId), eq(captureEvents.userType, device.userType)));
  const status = event?.status ?? "dismissed";
  const result: CaptureSignalResult = status === "recorded" ? { id: clientSignalId, result: "recorded", eventId: job.eventId, outcome: { state: "recorded" } }
    : status === "review" ? { id: clientSignalId, result: "review", eventId: job.eventId, outcome: { state: "review" } }
      : status === "held" ? { id: clientSignalId, result: "held", eventId: job.eventId, outcome: { state: "held" } }
        : status === "waiting" ? { id: clientSignalId, result: "queued", eventId: job.eventId, reason: "waiting_duplicate", outcome: { state: "review", reason: "waiting_duplicate" } }
          : { id: clientSignalId, result: "dismissed", eventId: job.eventId, outcome: { state: "nothing", reason: "dismissed" } };
  if (job.notice && !job.delivered) {
    const [taken] = await getDb().update(captureAiJobs).set({ noticeDeliveredAt: new Date() }).where(and(mine, isNull(captureAiJobs.noticeDeliveredAt)));
    if (Number((taken as { affectedRows?: number }).affectedRows ?? 0) === 1) result.notice = job.notice as CaptureNotice;
  }
  return result;
}

// Opening the app brings waiting messages forward at most once a minute per person.
const nudges = createRateLimiter(1, 60_000);

/**
 * The person is looking: their messages put back for later (a provider that was down, the ledger upgrade, the
 * admin's switch) are tried now instead of at their planned time, and the worker is woken. Cheap when nothing waits;
 * a job whose reason still holds is put back again without a model call. One waiting for the person's next day comes
 * forward only when their day has room for it now (a bigger plan, or a number the admin raised).
 */
export async function nudgeCaptureJobs(owner: { userId: number; userType: string }, now = new Date()): Promise<number> {
  try {
    await nudges.hit(`capture:nudge:${owner.userType}:${owner.userId}`);
  } catch {
    return 0;
  }
  const due = new Date(Math.floor(now.getTime() / 1000) * 1000);
  const mine = and(eq(captureAiJobs.userId, owner.userId), eq(captureAiJobs.userType, owner.userType), eq(captureAiJobs.status, "queued"));
  await bringWithinDay(owner, due);
  await getDb().update(captureAiJobs).set({ nextAt: due }).where(and(mine, gt(captureAiJobs.nextAt, due), or(isNull(captureAiJobs.outcome), ne(captureAiJobs.outcome, "daily_share"))));
  const [{ waiting }] = await getDb().select({ waiting: count() }).from(captureAiJobs).where(mine);
  if (waiting > 0) wakeCaptureModel();
  return waiting;
}

/** Brings the person's newest messages waiting for tomorrow forward, as many as today still allows of each kind. */
export async function bringWithinDay(owner: { userId: number; userType: string }, due: Date): Promise<void> {
  const waiting = await getDb().select({ id: captureAiJobs.id, imported: sql<number>`COALESCE(JSON_CONTAINS(${captureSignals.reading}, 'true', '$.imported'), 0)` })
    .from(captureAiJobs)
    .innerJoin(captureSignals, and(eq(captureSignals.id, captureAiJobs.signalId), eq(captureSignals.userId, captureAiJobs.userId), eq(captureSignals.userType, captureAiJobs.userType)))
    .where(and(eq(captureAiJobs.userId, owner.userId), eq(captureAiJobs.userType, owner.userType), eq(captureAiJobs.status, "queued"),
      eq(captureAiJobs.outcome, "daily_share"), gt(captureAiJobs.nextAt, due)))
    .orderBy(desc(captureAiJobs.id)).limit(1000);
  if (!waiting.length) return;
  const account = owner.userType === "oauth" ? users : localUsers;
  const [user] = await getDb().select({ plan: account.plan }).from(account).where(eq(account.id, owner.userId));
  if (!user) return;
  const limit = captureDailyReads(await getSystemSettings(), user.plan);
  for (const imported of [false, true]) {
    const ids = waiting.filter((job) => Boolean(Number(job.imported)) === imported).map((job) => job.id);
    const now = limit === 0 || !ids.length ? ids : ids.slice(0, Math.max(limit - await readsOfDay(owner, imported, due), 0));
    if (now.length) await getDb().update(captureAiJobs).set({ nextAt: due }).where(and(inArray(captureAiJobs.id, now), eq(captureAiJobs.status, "queued")));
  }
}

/** The person agreed to today's text: the messages that waited for their answer are read now. */
export async function resumeAfterConsent(owner: { userId: number; userType: string }): Promise<void> {
  if (await readingConsentOf(owner) !== "yes") return;
  const [result] = await getDb().update(captureAiJobs).set({ nextAt: new Date(Math.floor(Date.now() / 1000) * 1000) })
    .where(and(eq(captureAiJobs.userId, owner.userId), eq(captureAiJobs.userType, owner.userType), eq(captureAiJobs.status, "queued"), eq(captureAiJobs.outcome, "consent")));
  if (Number((result as { affectedRows?: number }).affectedRows ?? 0) > 0) wakeCaptureModel();
}

/**
 * A payment just recorded pays its commitment now rather than at the next sweep, and the notice the phone has not
 * shown yet says so («اتحسبت على Netflix»). A failure only leaves the work to the sweep.
 */
async function linkCommitmentNow(job: Job, owner: { userId: number; userType: string }, plan: string | null | undefined, eventId: number): Promise<void> {
  try {
    const [event] = await getDb().select({ expenseId: captureEvents.expenseId }).from(captureEvents)
      .where(and(eq(captureEvents.id, eventId), eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType)));
    if (!event?.expenseId) return;
    // Read before linking: filing the payment under its commitment edits the row, and an edit clears an unshown notice.
    const [current] = await getDb().select({ notice: captureAiJobs.notice, delivered: captureAiJobs.noticeDeliveredAt, lang: captureAiJobs.lang })
      .from(captureAiJobs).where(eq(captureAiJobs.id, job.id));
    const [link] = await matchCapturedNow(owner, plan, [event.expenseId]);
    if (link?.status !== "linked" || !link.title) return;
    const notice = current?.notice as CaptureNotice | null;
    if (!notice || current?.delivered) return;
    const line = current?.lang === "en" ? `Counted as ${link.title}` : `اتحسبت على ${link.title}`;
    await getDb().update(captureAiJobs).set({ notice: { ...notice, body: `${notice.body}
${line}`.slice(0, 500) } })
      .where(and(eq(captureAiJobs.id, job.id), isNull(captureAiJobs.noticeDeliveredAt)));
  } catch (err) {
    log.warn({ err, event: "capture.commitment_link_failed", jobId: job.id }, "Linking a captured payment now failed; the sweep will");
  }
}

/** At-least-once fetch: a notice stays until this same device explicitly acknowledges its successful OS post. */
export async function takeCaptureNotices(device: CaptureDevice): Promise<CaptureNoticesResponse> {
  const mine = and(eq(captureAiJobs.userId, device.userId), eq(captureAiJobs.userType, device.userType), eq(captureAiJobs.deviceId, device.deviceId));
  return getDb().transaction(async (tx) => {
    const ready = await tx
      .select({ id: captureAiJobs.id, eventId: captureAiJobs.eventId, notice: captureAiJobs.notice })
      .from(captureAiJobs)
      .where(and(mine, eq(captureAiJobs.status, "done"), isNull(captureAiJobs.noticeDeliveredAt), isNotNull(captureAiJobs.notice)))
      .orderBy(desc(captureAiJobs.id))
      .limit(21);
    const [{ pending }] = await tx.select({ pending: count() }).from(captureAiJobs).where(and(mine, inArray(captureAiJobs.status, ["queued", "running"])));
    return {
      notices: ready.slice(0, 20).filter((row) => row.eventId !== null).map((row) => ({ noticeId: row.id, eventId: row.eventId!, notice: row.notice as CaptureNotice })),
      pending,
      ...(ready.length > 20 ? { hasMore: true } : {}),
    };
  });
}

export async function acknowledgeCaptureNotices(device: CaptureDevice, ids: number[]): Promise<number> {
  if (!ids.length) return 0;
  const [result] = await getDb().update(captureAiJobs).set({ noticeDeliveredAt: new Date() }).where(and(
    eq(captureAiJobs.userId, device.userId), eq(captureAiJobs.userType, device.userType), eq(captureAiJobs.deviceId, device.deviceId),
    inArray(captureAiJobs.id, [...new Set(ids)]), eq(captureAiJobs.status, "done"), isNull(captureAiJobs.noticeDeliveredAt), isNotNull(captureAiJobs.notice),
  ));
  return Number((result as { affectedRows?: number }).affectedRows ?? 0);
}
