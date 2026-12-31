/**
 * The live call's wire protocol between the app (web, PWA, Capacitor) and the server's `/api/voice/v2` socket.
 *
 * Text frames carry the JSON messages below. Binary frames carry audio as 16-bit little-endian mono PCM:
 * 16 kHz from the app, sent only while the user is speaking (the app's voice detection decides), and 24 kHz
 * to the app. The first message on a socket must be `hello` with a ticket from `voice.startCall`; the session
 * token never travels in the URL.
 */
import { appLanguageOf, type AppLanguage } from "./app-language";

export const VOICE_PROTOCOL_VERSION = 2;
export const VOICE_INPUT_SAMPLE_RATE = 16_000;
export const VOICE_OUTPUT_SAMPLE_RATE = 24_000;
export const VOICE_SOCKET_PATH = "/api/voice/v2";
/** How long the server keeps a dropped call waiting for the app to come back. */
export const VOICE_RESUME_GRACE_MS = 45_000;
/** Longest typed message accepted in a call. */
export const VOICE_TEXT_MAX_LENGTH = 500;


/** Audio encodings the app can offer; the server answers with the one it picked in `ready`. */
export type VoiceCodec = "pcm16";
export type VoiceClientPlatform = "web" | "pwa" | "android" | "ios";

// ─── App → server ───────────────────────────────────────────────────

export type VoiceClientMessage =
  | {
      type: "hello";
      v: typeof VOICE_PROTOCOL_VERSION;
      /** A new call: the single-use ticket from `voice.startCall`. */
      ticket?: string;
      /** A call that dropped: the id and resume token from its `ready`. Either this or a ticket. */
      resume?: { callId: string; token: string };
      codecs: VoiceCodec[];
      client: VoiceClientPlatform;
      /** The app's language (decision 0088): the call's messages and cards follow it, its voice stays Egyptian. */
      language?: AppLanguage;
    }
  /** The app's voice detection heard the user stop; the server tells the model to answer now. */
  | { type: "speech_end" }
  /** Typed instead of spoken, for noisy places. */
  | { type: "text"; text: string }
  /** A tap on a draft card: an explicit confirmation or cancellation of that draft. */
  | { type: "confirm"; draftId: string }
  | { type: "cancel"; draftId: string }
  /** The phone's audio was taken by a phone call or another app: stop the meter and provider session until resumed. */
  | { type: "pause" }
  /** The phone got audio back: reconnect the provider session and resume the meter. */
  | { type: "resume" }
  | { type: "end" }
  | { type: "ping"; t: number }
  /**
   * The phone's audio engine failed (it could not start, or stopped mid-call): a short code from the platform's own
   * error, never content, so the server can record why a call fell back to text.
   */
  | { type: "audio_issue"; code: string }
  /**
   * Counts from the phone's side of the audio, sent a few seconds into the call and when it ends: frames the microphone
   * gave, audio sent, voice chunks received and played or dropped, whether the engine runs, and the route. Numbers,
   * flags and short codes only, never content.
   */
  | { type: "audio_stats"; stats: Record<string, number | boolean | string> };

// ─── Server → app ───────────────────────────────────────────────────

export type VoiceCallState =
  | "connecting"
  | "listening"
  | "thinking"
  | "speaking"
  | "awaiting_confirmation"
  | "paused"
  | "reconnecting";

/** What the assistant is fetching while it thinks, so the screen can say it ("بيراجع حساباتك…"). */
/**
 * What the call is waiting on, so the screen can say it: reading records, a stored report, memory, a calculation, a
 * market price, the app guide, saving a draft, a deep analysis (the analyst, may take several seconds) or an
 * in-domain web search. Unknown values must be shown as a generic "thinking" by the apps.
 */
export type VoiceWaitDetail =
  | "records"
  | "report"
  | "memory"
  | "thinking"
  | "price"
  | "guide"
  | "saving"
  | "analysis"
  | "market"
  | "search";

export interface VoiceFactCard {
  kind: "fact";
  id: string;
  title: string;
  period?: string;
  items: Array<{ label: string; value: number; unit?: string }>;
  /** Arabic note on what the numbers do not cover, e.g. that cash is not recorded. */
  coverage?: string;
}

export interface VoiceDraftCard {
  kind: "draft";
  draftId: string;
  title: string;
  items: Array<{
    label: string;
    amount?: number;
    detail?: string;
    /** Cairo business day (YYYY-MM-DD) when the entry is not for today. */
    date?: string;
    /** Wallet or account name matched by the reader, when any. */
    account?: string;
  }>;
  total?: number;
  /**
   * `executing`: confirmed and the write has started, its outcome not known yet (an older app shows no buttons and
   * no label for it, which is what it should do).
   */
  status: "pending" | "executing" | "executed" | "cancelled" | "expired" | "failed";
  /** Cannot be confirmed by voice: only a tap on the card executes it. */
  requiresTap?: boolean;
  expiresAt: string;
  /** Arabic outcome shown once the draft is settled. */
  message?: string;
}

export interface VoiceGuideCard {
  kind: "guide";
  title: string;
  steps: string[];
  /** An in-app route the card's button opens. */
  route?: string;
}

export interface VoicePriceCard {
  kind: "price";
  title: string;
  value: number;
  unit: string;
  source: string;
  /** The page the price was read from, when Google Search gave its address. */
  url?: string;
  asOf: string;
}

export type VoiceCard = VoiceFactCard | VoiceDraftCard | VoiceGuideCard | VoicePriceCard;

export interface VoiceCallSummary {
  /** What was written to the ledger or the app, verified. */
  done: string[];
  /** Drafts that were not executed. */
  notDone: string[];
  billedSeconds: number;
}

export type VoiceEndReason =
  | "user"
  | "time_limit"
  | "month_used"
  | "daily_cost_cap"
  | "inactive"
  | "provider"
  | "network"
  | "server";

export type VoiceErrorCode =
  | "ticket"
  | "not_allowed"
  | "month_used"
  | "daily_cost_cap"
  | "kill_switch"
  | "provider_unavailable"
  | "protocol"
  | "internal";

export type VoiceServerMessage =
  | {
      type: "ready";
      callId: string;
      resumeToken: string;
      codec: VoiceCodec;
      maxSeconds: number;
      /** True when this `ready` continues a call after a reconnect. */
      resumed: boolean;
    }
  | { type: "state"; state: VoiceCallState; detail?: VoiceWaitDetail }
  /** Live captions; shown, never stored. */
  | { type: "caption"; role: "user" | "assistant"; text: string }
  | { type: "card"; card: VoiceCard }
  /** The user spoke over the assistant: drop any queued audio. */
  | { type: "interrupted" }
  | { type: "notice"; kind: "time_warning" | "reconnecting" | "degraded"; secondsLeft?: number; message: string }
  | { type: "ended"; reason: VoiceEndReason; summary: VoiceCallSummary | null }
  | { type: "error"; code: VoiceErrorCode; message: string; fallback?: "chat" }
  | { type: "pong"; t: number };

// ─── Validation of what the app sends ───────────────────────────────

const PLATFORMS: readonly VoiceClientPlatform[] = ["web", "pwa", "android", "ios"];
const ID = /^[A-Za-z0-9_-]{8,80}$/;
/** A platform error code: letters, digits and a few separators, never free text. */
const AUDIO_ISSUE = /^[A-Za-z0-9_.:-]{1,80}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Parses one text frame from the app; anything malformed is null, never a partial message. */
export function parseVoiceClientMessage(raw: string): VoiceClientMessage | null {
  if (raw.length > 4096) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value) || typeof value.type !== "string") return null;

  switch (value.type) {
    case "hello": {
      if (value.v !== VOICE_PROTOCOL_VERSION) return null;
      const client = PLATFORMS.includes(value.client as VoiceClientPlatform) ? (value.client as VoiceClientPlatform) : "web";
      const codecs = Array.isArray(value.codecs) ? value.codecs.filter((c): c is VoiceCodec => c === "pcm16") : [];
      const base: Omit<Extract<VoiceClientMessage, { type: "hello" }>, "ticket" | "resume"> = {
        type: "hello",
        v: VOICE_PROTOCOL_VERSION,
        codecs: codecs.length ? codecs : ["pcm16"],
        client,
        ...(value.language === undefined ? {} : { language: appLanguageOf(value.language) }),
      };
      if (value.resume !== undefined) {
        if (!isRecord(value.resume)) return null;
        const { callId, token } = value.resume;
        if (typeof callId !== "string" || !ID.test(callId) || typeof token !== "string" || !ID.test(token)) return null;
        return { ...base, resume: { callId, token } };
      }
      return typeof value.ticket === "string" && ID.test(value.ticket) ? { ...base, ticket: value.ticket } : null;
    }
    case "speech_end":
    case "pause":
    case "resume":
    case "end":
      return { type: value.type };
    case "text": {
      if (typeof value.text !== "string") return null;
      const text = value.text.trim();
      return text && text.length <= VOICE_TEXT_MAX_LENGTH ? { type: "text", text } : null;
    }
    case "confirm":
    case "cancel":
      return typeof value.draftId === "string" && ID.test(value.draftId) ? { type: value.type, draftId: value.draftId } : null;
    case "ping":
      return typeof value.t === "number" && Number.isFinite(value.t) ? { type: "ping", t: value.t } : null;
    case "audio_stats": {
      if (!isRecord(value.stats)) return null;
      const entries = Object.entries(value.stats);
      if (entries.length > 20) return null;
      const stats: Record<string, number | boolean | string> = {};
      for (const [key, item] of entries) {
        if (!/^[A-Za-z]{1,24}$/.test(key)) return null;
        if (typeof item === "number" && Number.isFinite(item)) stats[key] = item;
        else if (typeof item === "boolean") stats[key] = item;
        else if (typeof item === "string" && AUDIO_ISSUE.test(item)) stats[key] = item;
        else return null;
      }
      return { type: "audio_stats", stats };
    }
    case "audio_issue":
      return typeof value.code === "string" && AUDIO_ISSUE.test(value.code) ? { type: "audio_issue", code: value.code } : null;
    default:
      return null;
  }
}
