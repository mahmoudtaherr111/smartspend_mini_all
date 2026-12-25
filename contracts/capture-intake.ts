/**
 * What a phone sends when it captures a bank, wallet or payment notification, and what the server answers
 * (decision 0028). The routes live under `/api/capture/v1` and are called by native code (Kotlin, Swift) with a
 * device token, never a session, so a capture keeps working while the app is closed and after the session expires.
 *
 * Native code cannot import this file: `contracts/capture-fixtures/` holds the cases both sides test against (the
 * phone's filter with the word lists `/config` sends), so they stay in step.
 */
import { z } from "zod";

export const CAPTURE_API_VERSION = 1;
/** The device token's header. Not `Authorization: Bearer`: the session code reads every Bearer token as a session. */
export const CAPTURE_DEVICE_HEADER = "x-capture-device";
export const CAPTURE_DEVICE_TOKEN_PREFIX = "cap_";

export const CAPTURE_BATCH_MAX = 20;
export const CAPTURE_TEXT_MAX = 2_000;
export const CAPTURE_TITLE_MAX = 200;
export const CAPTURE_SENDER_MAX = 64;
/** Room for a full batch of the longest messages: up to three bytes a character, and the fields around the text. */
export const CAPTURE_BODY_MAX_BYTES = 160 * 1024;
/** A signal older than this is refused: the phone's queue gives up on it. */
export const CAPTURE_SIGNAL_MAX_AGE_DAYS = 30;

/** Where the phone saw the money move. */
export const CAPTURE_CHANNELS = ["notification", "sms", "shortcut", "share"] as const;
export type CaptureChannel = (typeof CAPTURE_CHANNELS)[number];

/** The phone's own id for a signal: it sends the same id again after a lost answer, and the server keeps one. */
const signalId = z.string().min(8).max(64).regex(/^[A-Za-z0-9_-]+$/);

/** A long name or text is cut, never a reason to refuse the message that carries it. */
const cut = (max: number) => z.string().transform((value) => value.slice(0, max));

export const captureSignalSchema = z.object({
  id: signalId,
  channel: z.enum(CAPTURE_CHANNELS),
  /** The Android package that posted the notification. */
  app: z.string().max(128).nullish(),
  /** The SMS sender or conversation title, as the messaging app showed it. */
  sender: cut(CAPTURE_SENDER_MAX).nullish(),
  title: cut(CAPTURE_TITLE_MAX).nullish(),
  text: z.string().min(1).transform((value) => value.slice(0, CAPTURE_TEXT_MAX)),
  /** When the phone received it (ISO instant). */
  postedAt: z.string().datetime({ offset: true }),
  /** Read from the SMS inbox by an import of past days, not as it arrived: recorded without a notice on the phone. */
  imported: z.boolean().optional(),
});
export type CaptureSignal = z.infer<typeof captureSignalSchema>;

export const captureSignalsRequestSchema = z.object({
  signals: z.array(captureSignalSchema).min(1).max(CAPTURE_BATCH_MAX),
  /** The phone's interface language, for the notice the server writes. */
  lang: z.enum(["ar", "en"]).default("ar"),
});
export type CaptureSignalsRequest = z.infer<typeof captureSignalsRequestSchema>;

/** The batch as it arrives: each signal is checked on its own, so one that is not right never costs the others. */
export const captureSignalsEnvelopeSchema = captureSignalsRequestSchema.extend({ signals: z.array(z.unknown()).min(1).max(CAPTURE_BATCH_MAX) });

/**
 * What became of one signal. Every result is final: the phone deletes the text, and a result it does not know is
 * treated the same way.
 * - review: a transaction waiting for the user to confirm it (the notice asks).
 * - merged: another signal of the same payment is already waiting for the user's answer (decision 0029).
 * - held: over the plan's monthly limit: kept two months without a question, recorded if the user upgrades.
 * - recorded / dismissed: the payment was already answered (a retry, or a late signal of an answered payment).
 * - ignored: not a transaction (a code, an offer, a balance, a personal message): nothing is stored.
 * - rejected: the signal is not acceptable (its shape, too old, an app the catalog does not list).
 * - queued: the reader was unsure, and the admin's model reads it next (decision 0031); its question, if any, comes
 *   from `GET /api/capture/v1/notices` a few seconds later.
 */
export const CAPTURE_RESULTS = ["review", "merged", "held", "recorded", "dismissed", "ignored", "rejected", "queued"] as const;
export type CaptureResult = (typeof CAPTURE_RESULTS)[number];

/** What the user can answer from the notification without opening the app; "undo" takes back one recorded on its own. */
export const CAPTURE_ACTIONS = ["record", "dismiss", "undo"] as const;
export type CaptureAction = (typeof CAPTURE_ACTIONS)[number];

/** The local notification the phone shows for a signal, written by the server in the phone's language. */
export interface CaptureNotice {
  title: string;
  body: string;
  /** The buttons to show; empty when the user has to open the app (an amount to confirm, a foreign currency). */
  actions: CaptureAction[];
}

/**
 * Where a message stands, in words the phone can tell the person (`outcome` of a result). Added beside `result`,
 * which older builds keep reading; a build that does not know a state treats it as `reading`.
 * - recorded: in the ledger. review: waiting for the person's answer. held: over the month's limit.
 * - reading: the model is still reading it; the notice comes from `GET /notices`.
 * - delayed: waiting for the server; it goes on by itself (`reason`: server_upgrade, paused,
 *   over_budget, retrying), or for the person's yes to a new consent text (needs_consent).
 * - failed: it will not finish by itself; the person can type it (`reason`: unreadable, expired).
 * - nothing: no money moved (`reason`: not_transaction, declined, on_hold, otp, user_ignored, same_message).
 */
export const CAPTURE_OUTCOME_STATES = ["recorded", "review", "held", "reading", "delayed", "failed", "nothing"] as const;
export type CaptureOutcomeState = (typeof CAPTURE_OUTCOME_STATES)[number];
export interface CaptureOutcome {
  state: CaptureOutcomeState;
  reason?: string;
}

export interface CaptureSignalResult {
  id: string;
  result: CaptureResult;
  /** The payment's id (one per payment, whatever number of signals), for the notification's buttons and its id. */
  eventId?: number;
  /** Why it was ignored or rejected, as an id ("otp", "personal_sender", "too_old"). */
  reason?: string;
  notice?: CaptureNotice;
  /**
   * Where it stands. A batch of one signal is read before the answer when the model is quick (up to
   * `CAPTURE_INLINE_READ_MS`), so a phone can tell the person the result at once; a notice returned here is not
   * returned again by `GET /notices`.
   */
  outcome?: CaptureOutcome;
}

/** How long the server waits for the model before it answers a batch of one signal. */
export const CAPTURE_INLINE_READ_MS = 8_000;

export interface CaptureSignalsResponse {
  results: CaptureSignalResult[];
}

/** `POST /api/capture/v1/heartbeat`: a phone's health, a few times a day (decision 0034). No message content. */
export const captureHeartbeatSchema = z.object({
  /** The app may still read notifications. */
  access: z.boolean(),
  /**
   * When the system last had the app's notification listener bound: access can stay granted while the phone keeps the
   * app asleep, and then nothing is read.
   */
  listenerSeenAt: z.string().datetime({ offset: true }).nullable().optional(),
  /** The phone's battery setting lets the app run in the background. */
  batteryUnrestricted: z.boolean().optional(),
  /** The app may show notifications (its questions). */
  notifications: z.boolean(),
  /** Signals waiting on the phone to be sent. */
  waiting: z.number().int().min(0).max(100_000),
  /** When the phone last captured a message, if ever. */
  lastCaptureAt: z.string().datetime({ offset: true }).nullable().optional(),
  appVersion: z.string().max(32).optional(),
});
export type CaptureHeartbeat = z.infer<typeof captureHeartbeatSchema>;

/** `GET /api/capture/v1/notices`: the notices of this phone's queued signals read since it last asked. */
export interface CaptureNoticesResponse {
  notices: Array<{ noticeId: number; eventId: number; notice: CaptureNotice }>;
  /** This phone's signals still waiting for the model: ask again later when it is more than zero. */
  pending: number;
  hasMore?: boolean;
}

/** A successful OS post is acknowledged explicitly; fetching a response alone is never delivery. */
export const captureNoticeAckSchema = z.object({ noticeIds: z.array(z.number().int().positive()).min(1).max(20) });

export const captureActionRequestSchema = z.object({
  /** The phone's id for this tap: repeating it changes nothing. */
  actionId: signalId,
  eventId: z.number().int().positive(),
  action: z.enum(CAPTURE_ACTIONS),
});
export type CaptureActionRequest = z.infer<typeof captureActionRequestSchema>;

export interface CaptureActionResponse {
  result: "recorded" | "dismissed";
  expenseId?: number;
}

/**
 * The phone's only filter (decision 0049): a message whose title or text holds one of these words is sent; the
 * server judges everything else. Fixed code on the phone folds and compares them; the server never sends a pattern.
 */
export interface CaptureGateConfig {
  schema: 2;
  keywords: string[];
}

export interface CaptureConfig {
  apiVersion: number;
  /** Whether the server takes signals from this person now: the admin's switch and the consent to today's text. */
  enabled: boolean;
  /**
   * Whether the phone goes on keeping messages to send: the person's last word is yes, whichever text they read. It
   * stays true while the server is closed or waits for a yes to a new text; the messages go once it takes them.
   */
  keep: boolean;
  consent: { capture: boolean; aiReading: boolean };
  /** Builds older than this stop and ask for an update. */
  minClientVersion: string;
  catalogVersion: string;
  sources: Array<{
    slug: string;
    kind: string;
    nameAr: string;
    nameEn: string;
    androidPackages: string[];
    senderIds: string[];
    /** Every name it sends messages under: the phone lets no other sender's message out on its own (SenderGate.kt). */
    senderNames: string[];
  }>;
  gate: CaptureGateConfig;
  batchMax: number;
  textMax: number;
}

/** Errors the routes answer with, as `{ error }`. */
export const CAPTURE_ERRORS = [
  "invalid_device",
  "capture_disabled",
  "consent_required",
  "invalid_request",
  "rate_limited",
  "not_found",
  // The build is older than `minClientVersion`: the phone stops sending and asks for an update (HTTP 426).
  "update_required",
] as const;
export type CaptureError = (typeof CAPTURE_ERRORS)[number];

/** Consents a user gives for capture, each with the version of the text they agreed to. */
/** `message_samples`: keep the redacted message and its reading to build a reader that needs no model (v7 §8). */
export const CAPTURE_CONSENT_SCOPES = ["capture", "ai_reading", "message_samples", "purpose_questions"] as const;
export type CaptureConsentScope = (typeof CAPTURE_CONSENT_SCOPES)[number];
