/**
 * One live call: the app's socket on one side, a speech engine on the other, the brain (instructions, tools,
 * checks) in between, and the meter running only while both are connected.
 *
 * A dropped app does not end the call: the engine is closed (its resumption handle kept), the state goes to
 * Redis, and for VOICE_RESUME_GRACE_MS any server can pick the call up again. Billed time, tokens and cost are
 * checkpointed every 15 seconds, so a server that dies mid-call has already written what the call used.
 */
import type { PersonaId } from "../../personas";
import { randomBytes, randomUUID } from "crypto";
import {
  VOICE_RESUME_GRACE_MS,
  type VoiceCallState,
  type VoiceCard,
  type VoiceClientMessage,
  type VoiceEndReason,
  type VoiceServerMessage,
  type VoiceWaitDetail,
} from "../../../../contracts/voice-protocol";
import { createLogger } from "../../../lib/log";
import type {
  EngineEvent,
  EngineUsage,
  ThinkingLevel,
  ToolCallRequest,
  ToolCallResult,
  ToolDeclaration,
  ToolScheduling,
  VoiceEngine,
} from "../engine/types";
import { SessionOpenError, sessionThinks } from "../engine/gemini-live";
import type { CallPersistence } from "./persistence";
import type { ProjectFailure } from "./project-faults";
import { LostToolCallGuard } from "./lost-call-guard";
import {
  addUsage,
  emptyUsage,
  usageCostUsd,
  type UsageTotals,
} from "./pricing";
import { hashSecret, type TranscriptLine } from "./store";
import { compressionFor, ContextMeter, type ContextStats } from "./context-window";

const log = createLogger("voice-call");

/** This server's name in a call's state, so a server that lost a call to another does not close it. */
export const VOICE_INSTANCE_ID = randomUUID();

export interface CallIdentity {
  callId: string;
  userId: number;
  userType: "oauth" | "local";
  plan: string;
  role: string;
}

export interface CallOptions {
  /** The Live model and its session thinking level (fixed for the session: gemini-4-live cannot change it mid-call). */
  model: string;
  voiceName: string;
  /** The assistant on the call and whether it may laugh (decision 0085); missing on calls stored before it. */
  persona?: PersonaId;
  laughter?: boolean;
  thinkingLevel: ThinkingLevel;
  /** BCP-47 speech language for the provider (`ar-EG`), when the model takes one. */
  languageCode?: string;
  /** Words the provider's speech recognition should expect. */
  vocabulary?: string[];
  /** Silence after which the provider ends a turn itself. */
  silenceMs?: number;
  /** Deep analysis this call may run (the plan's highest level and how many). */
  analysis?: { maxLevel: "off" | "low" | "medium" | "high"; perCall: number };
  /** Market lookups and searches a user may run a day. */
  searchesPerDay?: number;
  maxSeconds: number;
  /** Provider cost this call may still spend under the user's daily cap; null means no cap. */
  costBudgetUsd: number | null;
  client: string;
}

/** The app's end of the call, whatever socket carries it. */
export interface ClientChannel {
  readonly open: boolean;
  sendJson(message: VoiceServerMessage): void;
  sendAudio(pcm: Buffer): void;
  close(code?: number): void;
}

export interface ToolRunContext {
  identity: CallIdentity;
  signal: AbortSignal;
  beforeWrite?: (draftId: string) => Promise<boolean>;
}

export interface ToolRunOutcome {
  response: Record<string, unknown>;
  card?: VoiceCard;
  scheduling?: ToolScheduling;
  /** What a text model the tool asked cost at the provider, added to the call's cost and its daily cap. */
  costUsd?: number;
}

export interface SpeechCheck {
  /** The incident's kind; a number said wrong unless given. */
  kind?: string;
  note: string | null;
  incident: Record<string, string | number | boolean | null>;
}

/** What the call asks of the brain; see api/services/voice/brain. */
export interface CallBrain {
  prepare(
    identity: CallIdentity,
    options: CallOptions,
  ): Promise<{ instruction: string; tools: ToolDeclaration[] }>;
  /**
   * The instruction again with today's figures, after a write or external record change moved the ledger; no side
   * effects (no profile question is marked asked). The call hands it to the engine mid-session (`contextUpdate`).
   */
  refreshInstruction?(
    identity: CallIdentity,
    options: CallOptions,
    refreshOptions?: { preserveLatestBatch?: boolean },
  ): Promise<string | null>;
  /** A note that makes the model open the call, or continue it after a reconnect without greeting again. */
  openingNote(resumed: boolean, recent: TranscriptLine[]): string;
  /** The note when every tool answer is in and the model stays silent: say the answer now. Sent once per request. */
  /** Told to the model once per request when it owes an answer and stays silent: after its tools, or after the user's turn. */
  replyNudge?(after: "tool" | "turn"): string;
  /**
   * Marks a note as the app's own, with the call's tag, so words the user types or says claiming to be from the app
   * are not taken for it.
   */
  appNote?(text: string): string;
  runTool(
    call: ToolCallRequest,
    context: ToolRunContext,
  ): Promise<ToolRunOutcome>;
  /**
   * True for a tool whose run may write (a confirmation). Its time limit does not report a failure: the write may
   * still land, so the model hears that it is still running and the outcome follows as a note once known.
   */
  writes?(toolName: string): boolean;
  /** What the screen should say the assistant is doing while these tools run. */
  waitDetail?(calls: ToolCallRequest[]): VoiceWaitDetail | undefined;
  /**
   * Called with the user's words as transcribed. An answer means the person may be in danger: the card with the
   * numbers that help goes on the screen and the note to the model at once, over whatever it is saying.
   */
  onUserWords?(text: string): { note: string; card: VoiceCard } | null | void;
  onUserRequest?(epoch: number, audio: boolean): void;
  onUserSpeechEnded?(): void;
  /**
   * Called with the assistant's words as transcribed. A returned incident is recorded; a returned note is sent to the
   * model at once so it corrects itself.
   */
  onAssistantWords?(text: string, presented?: boolean): SpeechCheck | null;
  /** Called only after a complete held reply passed its checks. */
  onAssistantPresented?(text: string): void;
  /** The model finished a turn; what it said last is checked in full. */
  onTurnEnd?(): SpeechCheck | null;
  /** Draft read-backs and the first receipt after a write are checked before any audio or captions leave. */
  verifySpeechBeforePlayback?(): boolean;
  claimsUnconfirmedDone?(text: string): boolean;
  unconfirmedDoneNote?(): string;
  /** A tap on a draft card. */
  onCardAction?(
    action: "confirm" | "cancel",
    draftId: string,
    identity: CallIdentity,
    beforeWrite?: (draftId: string) => Promise<boolean>,
  ): Promise<{ card: VoiceCard; note: string } | null>;
  /**
   * Settles writes that started and never answered (the connection to the records dropped, or the server stopped
   * during one): the records are asked, and what is missing is written again under the same keys, with `beforeWrite`'s
   * permission. Null for `beforeWrite` only asks. `left` counts those still unknown.
   */
  settleWrites?(
    identity: CallIdentity,
    beforeWrite: ((draftId: string) => Promise<boolean>) | null,
  ): Promise<{ settled: Array<{ card: VoiceCard; note: string }>; left: number }>;
  /** True while a draft waits for the user's answer: the call is not cut off in the middle of it. */
  awaitingConfirmation?(): boolean;
  /** Current cards of recent drafts, sent again after a reconnect so no card stays stuck on "saving". */
  draftCards?(): VoiceCard[];
  /** One draft's current card, sent back when a tap cannot run so the app stays in sync. */
  draftCard?(draftId: string): VoiceCard | null;
  /** What the end card lists. */
  summary?(): { done: string[]; notDone: string[] };
  /** Counts for the admin's call list: deep analyses run and market lookups or searches made. */
  usageCounts?(): { analyses: number; searches: number };
  /** What the user asked to forget during the call, saved with the words for the post-call summary to leave out. */
  forgotten?(): string[];
  /** Serializable brain state to carry across servers with the call. */
  snapshot?(): unknown;
  restore?(state: unknown): void;
}

export interface CallSessionDeps {
  createEngine(): VoiceEngine | Promise<VoiceEngine>;
  brain: CallBrain;
  persistence: CallPersistence;
  /**
   * `saved`; `superseded` (or `false`) when another server owns the call or it ended; `unavailable` when the store
   * could not be reached: the call keeps going and tries again.
   */
  saveState(callId: string, state: StoredCall): Promise<void | boolean | "saved" | "superseded" | "unavailable">;
  loadState(callId: string): Promise<StoredCall | null>;
  /** Tells a tombstone (another server ended the call) apart from a store that cannot be read; see store.ts. */
  readState?(
    callId: string,
  ): Promise<{ kind: "state"; state: StoredCall } | { kind: "closed" } | { kind: "missing" } | { kind: "unavailable" }>;
  deleteState(callId: string): Promise<void>;
  saveTranscript(callId: string, lines: TranscriptLine[]): Promise<void>;
  onEnded?(callId: string, reason: VoiceEndReason): void;
  /** The call moved to another server; drop it from this one's registry. */
  onReleased?(callId: string): void;
  /**
   * The call's seat in its model's shared pool (gateway/admission.ts): taken or renewed on connecting and at every
   * checkpoint, given back when the call ends. `refused` tells the pool Google refused the call's project, for quota,
   * for its key or for anything else, and answers whether the call may take a seat on another one.
   */
  seat?: {
    /**
     * `true` held; `false` no seat (pool full, quota pause, lost); `"stopped"` the admin's kill switch; `"not_allowed"`
     * the user's plan or exception no longer allows calls. Only `true` is a seat.
     */
    hold(model: string, joining?: boolean): Promise<boolean | "stopped" | "not_allowed">;
    release(model: string, keepUser?: boolean): Promise<void>;
    refused(model: string, failure: ProjectFailure): Promise<boolean>;
    /** The call goes on, on another project. */
    moved?(): void;
    /** Each model response's token counts, so the call's project can count its new input this minute (decision 0086). */
    meter?(usage: EngineUsage): void;
  };
  checkpointMs?: number;
  graceMs?: number;
  inactiveMs?: number;
  /** How long a single pause holds the call when another call or app takes the phone's audio (default 60 s). */
  pauseTimeoutMs?: number;
  /** Cumulative pause time allowed across one call (default 180 s, or 2× pauseTimeoutMs when overridden). */
  maxTotalPausedMs?: number;
  /** Maximum pause cycles allowed in one call (default 5). */
  maxPausesPerCall?: number;
  toolTimeoutMs?: number;
  /**
   * How long the screen shows "thinking" after the last tool answer before assuming the model will not speak (a
   * session that thinks says IDLE itself, and waits twice this before the screen gives up).
   */
  replyWaitMs?: number;
  /** Hard deadline for one request, including reasoning before any tool. */
  taskTimeoutMs?: number;
}

/** What goes to Redis so another server can continue the call. */
export interface StoredCall {
  /** When this state was written; a resume after the hold has passed is refused even if the store still has it. */
  savedAt?: number;
  identity: CallIdentity;
  options: CallOptions;
  resumeTokenHash: string;
  handle: string | null;
  owner: string;
  epoch: number;
  revision?: number;
  billedMs: number;
  turns: number;
  /** Absent in calls stored before utterances were counted apart from the user's turns. */
  utterances?: number;
  requestEpoch?: number;
  previewRecovery?: { retries: number; finished: boolean };
  toolCalls: number;
  incidents: number;
  reconnects: number;
  usage: UsageTotals;
  /** The tools' text-model cost so far; absent in calls stored before it was counted. */
  toolCostUsd?: number;
  firstAudioMs: number[];
  transcript: TranscriptLine[];
  warned: boolean;
  brain: unknown;
  modelSegments?: ModelSegment[];
  /** What each model response re-read (context-window.ts); absent in calls stored before decision 0075. */
  context?: ContextStats;
  /** Cumulative milliseconds spent paused in this call, persisted across reconnects. */
  totalPausedMs?: number;
  /** Number of pauses taken in this call, persisted across reconnects. */
  pauseCount?: number;
  /** Timestamp when the call entered its current pause, if paused when saved. */
  pausedAt?: number | null;
}

export interface ModelSegment {
  model: string;
  thinkingLevel: ThinkingLevel | null;
  billedMs: number;
  usage: UsageTotals;
  toolCostUsd: number;
}

const WARNING_BEFORE_MS = 60_000;
/** Projects a refused session is tried on before the call gives up; each try takes a second or two. */
const MAX_PROJECT_MOVES = 3;
/**
 * After a failure that is not a refusal (Google did not answer), another project is tried only this soon after the first
 * try: the app gives a connection 15 seconds, and one try may take six.
 */
const FAULT_MOVE_WINDOW_MS = 8_000;
/**
 * Added to a read's answer when the user spoke again while it ran: both Live models otherwise take an answer to the
 * old request as the answer to the new one ("مفيش التزامات" from a balance read; .agents evidence F4).
 */
export const EARLIER_REQUEST_NOTE =
  "النتيجة دي لطلب قبل كلام المستخدم الأخير. استخدمها بس لو لسه بترد على اللي طلبه دلوقتي.";
const CONFIRMATION_GRACE_MS = 30_000;
const PAUSE_TIMEOUT_MS = 60_000;
const MAX_TOTAL_PAUSED_MS = 180_000;
const MAX_PAUSES_PER_CALL = 5;
const PAUSE_SEAT_RENEWAL_MS = 25_000;
const TRANSCRIPT_MAX_CHARS = 24_000;

/**
 * Extracts a server-worded refusal (quota, allowance, rate limit) so the voice model can tell the caller the real
 * reason instead of a generic "I can't right now". Strips upgrade wording when the caller is already on a paid plan.
 */
function serverRefusal(
  error: unknown,
  plan: string,
): { reason: string; message: string } | null {
  if (!(error instanceof Error)) return null;
  const code = (error as { code?: unknown }).code;
  if (code !== "FORBIDDEN" && code !== "TOO_MANY_REQUESTS") return null;
  let message = error.message.trim();
  if (!message || /^[a-z_]+$/.test(message)) return null;
  if (plan !== "free") {
    const stripped = message
      .replace(/[،,]?\s*(?:أو\s+)?(?:تقدر\s+ترقّ?ي|يمكنك\s+الترقية|الترقية)[^.!؟]*\.?/g, "")
      .trim();
    if (stripped) {
      message = /[.!؟]$/.test(stripped) ? stripped : `${stripped}.`;
    }
  }
  const cause = (error as { cause?: unknown }).cause as { limitKind?: unknown } | undefined;
  const limitKind =
    typeof cause?.limitKind === "string" && /^[a-z_]+$/.test(cause.limitKind)
      ? cause.limitKind
      : null;
  const reason =
    limitKind ?? (code === "TOO_MANY_REQUESTS" ? "rate_limited" : "limit_reached");
  return { reason, message };
}

function percentile(values: number[], fraction: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

export class CallSession {
  private engine: VoiceEngine | null = null;
  private channel: ClientChannel | null = null;
  private state: VoiceCallState = "connecting";
  private stateDetail: VoiceWaitDetail | undefined;
  private status: "starting" | "live" | "paused" | "resuming" | "reconnecting" | "ended" = "starting";
  private resumeToken = "";
  private resumeTokenHash = "";
  private handle: string | null = null;
  private epoch = 0;
  private stateRevision = 0;
  private billedMs = 0;
  private connectedSince: number | null = null;
  /** The user's requests: each time they stop speaking or send typed words. Tool answers are tied to one of them. */
  private turns = 0;
  private requestEpoch = 0;
  private audioRequestOpen = false;
  private providerWorking = false;
  private taskTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingWrites = 0;
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private settleTries = 0;
  private connectionGeneration = 0;
  private readonly pendingEngines = new Set<VoiceEngine>();
  private readonly heldModels = new Set<string>();
  /** Consecutive checkpoints whose state could not be stored (Redis unreachable): the call ends only after several. */
  private storeFailures = 0;
  /** Typed messages in the last minute: each one is a billed model turn, so a client cannot send them without limit. */
  private textTimes: number[] = [];
  /** The model's spoken utterances (each `turn_complete`); a thinking model says several per request. */
  private utterances = 0;
  /** What each model response re-read. */
  private context = new ContextMeter();
  private toolCalls = 0;
  private incidents = 0;
  private reconnects = 0;
  private usage: UsageTotals = emptyUsage();
  private toolCostUsd = 0;
  private firstAudioMs: number[] = [];
  private speechEndedAt: number | null = null;
  private transcript: TranscriptLine[] = [];
  private warned = false;
  private extended = false;
  private lastActivity = Date.now();
  private ticker: ReturnType<typeof setInterval> | null = null;
  private lastCheckpoint = 0;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private pauseRenewalTimer: ReturnType<typeof setInterval> | null = null;
  private pausedAt: number | null = null;
  private totalPausedMs = 0;
  private pauseCount = 0;
  private pauseGeneration = 0;
  /** Every tool answer is in and the model's spoken answer to them has not started yet. */
  private replyOwed = false;
  private audioIssues = 0;
  private audioStatsReports = 0;
  private clientAudio: Record<string, number | boolean | string> | null = null;
  private replyTimer: ReturnType<typeof setTimeout> | null = null;
  /** Tool calls still running. */
  private runningTools = 0;
  /** The request whose silence after its tool answers was already nudged once. */
  private nudgedRequest = -1;
  /** The model is generating or working; the app's own notes wait for it to be idle. */
  private modelBusy = false;
  /** App notes held until the model is idle, so they never cut off what it is saying. */
  private notes: string[] = [];
  /** The model is speaking an utterance (audio or words since its last turn end). */
  private speakingUtterance = false;
  /** When the user's speaker finishes what was sent: the PCM's length added to whichever is later, now or the last end. */
  private playbackUntil = 0;
  /** A limit reached while the assistant was mid-sentence: the call ends once the sentence has played. */
  private endWhenQuiet: VoiceEndReason | null = null;
  /**
   * Tool answers that came back while the model was still saying its line before the tool ("ثواني أراجعلك"): held
   * until that line ends. Measured on gemini-4-live (2026-12-10): an answer sent mid-line was taken in silently in
   * 5 of 6 tries and the number never said; held until the line ended, it was said in 6 of 6.
   */
  private heldResults: Array<{ engine: VoiceEngine; result: ToolCallResult }> = [];
  /**
   * The model finished its line while a tool still ran: its answer then goes with INTERRUPT scheduling, because an
   * answer that arrives after the turn ended was taken in silently (eval 2026-12-10: a 5.7 s record_draft, never read
   * back) — there is nothing left to interrupt.
   */
  private lineEndedDuringTools = false;
  private lastClientAudioAt = 0;
  private readonly cancelledTools = new Set<string>();
  /** Holds a draft's read-back that claims it is done before consent (lost-call-guard.ts), so it is never heard. */
  private previewGuard: LostToolCallGuard | null = null;
  private guardTimer: ReturnType<typeof setTimeout> | null = null;
  private protectedSpeech: { epoch: number; audio: Buffer[]; words: string[]; bytes: number; chars: number } | null = null;
  private protectedSpeechTimer: ReturnType<typeof setTimeout> | null = null;
  private suppressOldProtectedSpeech = false;
  /**
   * Whether the utterance being received is held for checking, decided by its first chunk and kept until its turn
   * ends. A line that began unheld («ماشي») and then called a draft tool keeps playing to its end: its last audio
   * arrives after the call, and held then without its words it ended the call as unverifiable.
   */
  private utteranceHeld: boolean | null = null;
  /** Server-triggered correction interrupts sent since the user's last request (prevents back-to-back loops). */
  private consecutiveCorrections = 0;
  private readonly toolAborts = new Map<string, AbortController>();
  private attachChain: Promise<void> = Promise.resolve();

  private modelSegments: ModelSegment[] = [];

  constructor(
    readonly identity: CallIdentity,
    public options: CallOptions,
    private readonly deps: CallSessionDeps,
  ) {
    this.openModelSegment();
    if (deps.brain.claimsUnconfirmedDone)
      this.previewGuard = new LostToolCallGuard({
        claimsFailure: deps.brain.claimsUnconfirmedDone.bind(deps.brain),
        maxRetries: 1,
      });
  }

  /** A call that another server (or this one, before a restart) was running. */
  static restore(stored: StoredCall, deps: CallSessionDeps): CallSession {
    const session = new CallSession(stored.identity, stored.options, deps);
    session.resumeTokenHash = stored.resumeTokenHash;
    session.handle = stored.handle;
    session.epoch = stored.epoch;
    session.stateRevision = stored.revision ?? 0;
    session.billedMs = stored.billedMs;
    session.turns = stored.turns;
    session.requestEpoch = stored.requestEpoch ?? stored.turns;
    session.previewGuard?.restore(stored.previewRecovery);
    session.utterances = stored.utterances ?? 0;
    session.toolCalls = stored.toolCalls;
    session.incidents = stored.incidents;
    session.reconnects = stored.reconnects;
    session.usage = stored.usage;
    session.toolCostUsd = stored.toolCostUsd ?? 0;
    session.modelSegments = stored.modelSegments?.length
      ? stored.modelSegments
      : [
          {
            model: stored.options.model,
            thinkingLevel: stored.options.thinkingLevel ?? null,
            billedMs: stored.billedMs,
            usage: structuredClone(stored.usage),
            toolCostUsd: stored.toolCostUsd ?? 0,
          },
        ];
    session.firstAudioMs = stored.firstAudioMs;
    session.transcript = stored.transcript;
    session.warned = stored.warned;
    session.context = ContextMeter.restore(stored.context);
    session.totalPausedMs = stored.totalPausedMs ?? 0;
    session.pauseCount = stored.pauseCount ?? 0;
    session.pausedAt = stored.pausedAt ?? null;
    session.status = "reconnecting";
    deps.brain.restore?.(stored.brain);
    return session;
  }

  get callId(): string {
    return this.identity.callId;
  }

  get ended(): boolean {
    return this.status === "ended";
  }

  verifyResumeToken(token: string): boolean {
    return (
      Boolean(this.resumeTokenHash) &&
      hashSecret(token) === this.resumeTokenHash
    );
  }

  /** Connects (or reconnects) the app. Resolves once the engine is live or the call has ended. */
  attach(channel: ClientChannel, resumed: boolean): Promise<void> {
    this.attachChain = this.attachChain.then(() =>
      this.doAttach(channel, resumed),
    );
    return this.attachChain;
  }

  private async doAttach(
    channel: ClientChannel,
    resumed: boolean,
  ): Promise<void> {
    if (this.status === "ended") {
      channel.sendJson({
        type: "error",
        code: "protocol",
        message: "المكالمة دي خلصت.",
      });
      channel.close(1000);
      return;
    }
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.graceTimer = null;
    this.clearPauseTimers();
    this.accruePause();
    this.pauseGeneration += 1;
    if (this.channel && this.channel !== channel) this.channel.close(4001);
    // The app came back while this server still runs the call (a network switch it noticed before we did): bill the
    // time so far and close the provider session first, so it neither leaks nor reconnects on its own; the new
    // engine resumes it on the same handle.
    if (this.engine || this.connectedSince !== null) {
      this.accrue();
      this.stopTicker();
      this.closeEngine();
      if (this.status === "live") this.status = "reconnecting";
    }
    this.channel = channel;
    this.epoch += 1;
    // Claim the call before the engine connects, so the server that lost it sees the new owner.
    if (!(await this.persistState())) {
      if (!this.ended) {
        this.send({ type: "error", code: "provider_unavailable", message: "مش قادرين نرجّع الاتصال دلوقتي. افتح مكالمة جديدة بعد شوية.", fallback: "chat" });
        await this.end("server");
      }
      return;
    }
    this.send({
      type: "state",
      state: resumed ? "reconnecting" : "connecting",
    });

    const seat = this.deps.seat ? await this.deps.seat.hold(this.options.model).catch(() => false as const) : true;
    if (seat !== true) {
      this.send(this.seatRefusal(seat));
      await this.end(seat === false ? "provider" : "server", { failed: !resumed });
      return;
    }
    this.heldModels.add(this.options.model);
    const connected = await this.connectEngine(resumed);
    if (this.ended) return;
    if (connected !== "ok") {
      this.send({
        type: "error",
        code: "provider_unavailable",
        message:
          connected === "quota"
            ? "المكالمات وصلت لحد الاستخدام المسموح دلوقتي. جرب بعد شوية، أو كمل بالكتابة في الشات."
            : "محرك الصوت مش متاح دلوقتي. تقدر تكمل بالكتابة في الشات.",
        fallback: "chat",
      });
      await this.end("provider", { failed: !resumed });
      return;
    }

    this.resumeToken = `rt_${randomBytes(24).toString("base64url")}`;
    this.resumeTokenHash = hashSecret(this.resumeToken);
    if (this.status === "starting")
      await this.deps.persistence.markLive(this.callId).catch(() => undefined);
    if (resumed) this.reconnects += 1;
    this.status = "live";
    this.connectedSince = Date.now();
    this.lastActivity = Date.now();
    this.send({
      type: "ready",
      callId: this.callId,
      resumeToken: this.resumeToken,
      codec: "pcm16",
      maxSeconds: this.options.maxSeconds,
      resumed,
    });
    if (resumed) {
      for (const card of this.deps.brain.draftCards?.() ?? []) {
        this.send({ type: "card", card });
      }
    }
    this.setState("listening");
    this.modelBusy = true;
    this.engine?.sendText(
      this.tagged(
        this.deps.brain.openingNote(resumed, this.transcript.slice(-6)),
      ),
    );
    this.startTicker();
    await this.persistState();
    // A write this call was making when it broke: what happened to it is found out now.
    if (resumed) void this.settleWrites();
    // The app may have gone while the engine was connecting: then the call waits for it like any dropped call.
    if (!channel.open) this.detach(channel);
  }

  /**
   * Opens the provider session. A project that fails it (quota, its key, no answer, an error) is left for another one,
   * where the call goes on as a new session with its words so far (decisions 0087 and 0089); `quota` or `failed` when no
   * project takes it. Every failure is reported, the last one too.
   */
  private async connectEngine(resumed: boolean, history?: Array<{ role: "user" | "model"; text: string }>): Promise<"ok" | "quota" | "failed"> {
    const startedAt = Date.now();
    let result = await this.openSession(resumed, history);
    for (let moves = 0; typeof result !== "string"; moves++) {
      const late = result.kind === "fault" && Date.now() - startedAt > FAULT_MOVE_WINDOW_MS;
      if (!(await this.takeAnotherProject(result, moves < MAX_PROJECT_MOVES && !late))) return result.kind === "quota" ? "quota" : "failed";
      result = await this.openSession(false, this.historyForNewSession());
      if (result === "ok") this.deps.seat?.moved?.();
    }
    return result;
  }

  /** Leaves the project that failed the call, and takes a seat on another when `move`; false when there is none. */
  private async takeAnotherProject(failure: ProjectFailure, move = true): Promise<boolean> {
    const seat = this.deps.seat;
    if (!seat) return false;
    const generation = this.connectionGeneration;
    if (!(await seat.refused(this.options.model, failure).catch(() => false)) || !move) return false;
    if (this.ended || generation !== this.connectionGeneration) return false;
    if ((await seat.hold(this.options.model, true).catch(() => false)) !== true) return false;
    // The handle belongs to the project left behind.
    this.handle = null;
    return !this.ended && generation === this.connectionGeneration;
  }

  /**
   * The live session closed for good (quota, the key, or a line that did not come back): the call goes on, on another
   * project, as a new session that has its words so far. With no other project it ends, saying why.
   */
  private async moveProject(failure: ProjectFailure): Promise<void> {
    if (this.status !== "live") return;
    this.closeEngine();
    const generation = this.connectionGeneration;
    this.send({ type: "notice", kind: "degraded", message: "الخط بيتظبط، ثانية واحدة." });
    this.setState("reconnecting");
    let result: "ok" | "quota" | "failed" = failure.kind === "quota" ? "quota" : "failed";
    if (await this.takeAnotherProject(failure)) {
      result = await this.connectEngine(false, this.historyForNewSession());
      if (result === "ok") this.deps.seat?.moved?.();
    }
    // The app reconnected or the call ended meanwhile: that path owns the engine now.
    if (this.ended || generation !== this.connectionGeneration) return;
    if (result !== "ok") {
      this.send({
        type: "notice",
        kind: "degraded",
        message:
          result === "quota"
            ? "المكالمات وصلت لحد الاستخدام المسموح دلوقتي. كمل بالكتابة في الشات، أو جرب بعد شوية."
            : "محرك الصوت مش متاح دلوقتي. تقدر تكمل بالكتابة في الشات.",
      });
      await this.end("provider");
      return;
    }
    this.setState("listening");
    this.modelBusy = true;
    this.engine?.sendText(this.tagged(this.deps.brain.openingNote(true, this.transcript.slice(-6))));
    await this.persistState();
  }

  private async openSession(
    resumed: boolean,
    history?: Array<{ role: "user" | "model"; text: string }>,
  ): Promise<"ok" | "failed" | ProjectFailure> {
    const generation = this.connectionGeneration;
    let prepared: Awaited<ReturnType<CallBrain["prepare"]>>;
    try {
      prepared = await this.deps.brain.prepare(this.identity, this.options);
    } catch (err) {
      log.warn(
        { event: "voice.prepare_failed", callId: this.callId, err },
        "Call preparation failed",
      );
      return "failed";
    }
    const { instruction, tools } = prepared;
    const attempt = async (handle: string | null) => {
      const engine = await this.deps.createEngine();
      if (generation !== this.connectionGeneration || this.ended) {
        engine.close();
        throw new Error("connection_cancelled");
      }
      this.pendingEngines.add(engine);
      try {
        engine.onEvent((event) => this.onEngineEvent(engine, event));
        await engine.connect({
          model: this.options.model,
          voiceName: this.options.voiceName,
          systemInstruction: instruction,
          tools,
          thinkingLevel: this.options.thinkingLevel,
          languageCode: this.options.languageCode,
          vocabulary: this.options.vocabulary,
          silenceMs: this.options.silenceMs,
          compression: compressionFor(instruction, tools),
          resumptionHandle: handle ?? undefined,
          history,
        });
        if (generation !== this.connectionGeneration || this.ended)
          throw new Error("connection_cancelled");
        return engine;
      } catch (error) {
        engine.close();
        throw error;
      } finally {
        this.pendingEngines.delete(engine);
      }
    };
    const failed = (error: unknown): "failed" | ProjectFailure => {
      const reason = error instanceof Error ? error.message : "";
      const detail = error instanceof SessionOpenError ? error.detail : undefined;
      if (reason === "provider_quota") {
        log.warn(
          {
            event: "voice.provider_quota",
            callId: this.callId,
            model: this.options.model,
          },
          "Provider refused the session for quota",
        );
        return { kind: "quota", reason, detail };
      }
      if (reason === "provider_key") return { kind: "key", reason, detail };
      // The call ended or was taken over while it opened: nothing is wrong with the project.
      if (this.ended || generation !== this.connectionGeneration) return "failed";
      log.warn(
        {
          event: "voice.engine_connect_failed",
          callId: this.callId,
          err: error,
        },
        "Engine unavailable",
      );
      return { kind: "fault", reason: reason || "unknown", detail };
    };
    try {
      this.engine = await attempt(resumed ? this.handle : null);
      return "ok";
    } catch (error) {
      if (error instanceof Error && (error.message === "provider_quota" || error.message === "provider_key"))
        return failed(error);
      if (resumed && this.handle) {
        // The provider no longer knows the session: start a fresh one; the opening note carries the recent turns.
        log.warn(
          {
            event: "voice.resume_handle_rejected",
            callId: this.callId,
            err: error,
          },
          "Starting a fresh provider session",
        );
        this.handle = null;
        history = this.historyForNewSession();
        try {
          this.engine = await attempt(null);
          return "ok";
        } catch (retryError) {
          return failed(retryError);
        }
      }
      return failed(error);
    }
  }

  /** The app's socket closed without saying goodbye. */
  detach(channel: ClientChannel): void {
    if (this.channel !== channel || this.status === "ended") return;
    this.clearPauseTimers();
    this.channel = null;
    this.accrue();
    this.accruePause();
    this.pauseGeneration += 1;
    this.status = "reconnecting";
    this.stopTicker();
    this.closeEngine();
    void this.persistState();
    void this.checkpoint();
    const epoch = this.epoch;
    this.graceTimer = setTimeout(
      () => void this.onGraceExpired(epoch),
      this.deps.graceMs ?? VOICE_RESUME_GRACE_MS,
    );
  }

  private async onGraceExpired(epoch: number, attempt = 0): Promise<void> {
    if (this.status !== "reconnecting" || this.epoch !== epoch) return;
    // Another server may have picked the call up, or already ended it: then it is theirs, never finalized twice.
    const owner = await this.currentOwner();
    if (owner === "other" || owner === "closed") {
      this.releaseLocally();
      return;
    }
    if (owner === "unavailable" && attempt < 3) {
      this.graceTimer = setTimeout(() => void this.onGraceExpired(epoch, attempt + 1), 5_000);
      return;
    }
    await this.end("network");
  }

  /** Who holds the call in the shared store: this server, another one, nobody (ended), or unknown (store down). */
  private async currentOwner(): Promise<"self" | "other" | "closed" | "missing" | "unavailable"> {
    if (this.deps.readState) {
      const read = await this.deps.readState(this.callId).catch(() => ({ kind: "unavailable" as const }));
      if (read.kind !== "state") return read.kind;
      return read.state.owner !== VOICE_INSTANCE_ID || read.state.epoch > this.epoch ? "other" : "self";
    }
    const stored = await this.deps.loadState(this.callId).catch(() => null);
    if (!stored) return "missing";
    return stored.owner !== VOICE_INSTANCE_ID || stored.epoch > this.epoch ? "other" : "self";
  }

  /** Forgets the call on this server without ending it, after another server took it over. */
  private releaseLocally(): void {
    this.status = "ended";
    this.accruePause();
    this.pauseGeneration += 1;
    this.clearPauseTimers();
    this.stopTicker();
    this.closeEngine();
    this.channel?.close(4002);
    this.channel = null;
    this.deps.onReleased?.(this.callId);
  }

  onClientAudio(pcm: Buffer): void {
    if (this.status !== "live" || !this.engine) return;
    if (!this.audioRequestOpen) {
      this.audioRequestOpen = true;
      this.beginRequest(true);
    }
    this.lastActivity = Date.now();
    this.lastClientAudioAt = Date.now();
    if (this.state !== "listening" && this.state !== "awaiting_confirmation")
      this.setState("listening");
    this.engine.sendAudio(pcm);
  }

  async onClientMessage(message: VoiceClientMessage): Promise<void> {
    switch (message.type) {
      case "speech_end":
        if (this.status !== "live" || !this.engine) return;
        this.turns += 1;
        if (!this.audioRequestOpen) this.beginRequest(true);
        this.audioRequestOpen = false;
        this.deps.brain.onUserSpeechEnded?.();
        this.speechEndedAt = Date.now();
        this.modelBusy = true;
        this.engine.endOfSpeech();
        this.setState("thinking");
        this.expectReply("turn");
        return;
      case "text": {
        if (this.status !== "live" || !this.engine) return;
        // Each typed line is a billed model turn: a quick correction is fine, a flood is not (30 a minute).
        const now = Date.now();
        this.textTimes = this.textTimes.filter((t) => now - t < 60_000);
        if (this.textTimes.length >= 30) {
          this.send({ type: "notice", kind: "degraded", message: "استنى لحظة قبل الرسالة اللي جاية." });
          return;
        }
        this.textTimes.push(now);
        this.turns += 1;
        this.audioRequestOpen = false;
        this.beginRequest();
        this.lastActivity = Date.now();
        this.speechEndedAt = Date.now();
        this.addTranscript("user", message.text);
        const urgent = this.deps.brain.onUserWords?.(message.text);
        // Typed words are the user's own turn: they may cut the model off, as speaking over it does.
        this.modelBusy = true;
        this.engine.sendText(message.text);
        if (urgent) this.sendHelp(urgent);
        this.setState("thinking");
        this.expectReply("turn");
        return;
      }
      case "confirm":
      case "cancel": {
        if (!(await this.persistState())) {
          if (!this.ended) {
            const current = this.deps.brain.draftCard?.(message.draftId);
            if (current) this.send({ type: "card", card: current });
          }
          return;
        }
        if (this.protectedSpeech) this.suppressOldProtectedSpeech = true;
        this.discardProtectedSpeech();
        this.pendingWrites += 1;
        let outcome;
        try {
          outcome = await this.deps.brain.onCardAction?.(
            message.type,
            message.draftId,
            this.identity,
            (id) => this.beforeWrite(id),
          );
        } finally {
          this.pendingWrites = Math.max(0, this.pendingWrites - 1);
        }
        if (!outcome) {
          const current = this.deps.brain.draftCard?.(message.draftId);
          if (current) this.send({ type: "card", card: current });
          return;
        }
        this.send({ type: "card", card: outcome.card });
        if (outcome.card.kind === "draft" && outcome.card.status === "executing") this.settleLater();
        // A card tap that executed a write moved the ledger just like the confirm tool: refresh CALL FACTS and the
        // fact ledger before telling the model, so it never speaks or gets checked against stale pre-write totals.
        if (
          message.type === "confirm" &&
          outcome.card.kind === "draft" &&
          outcome.card.status === "executed"
        ) {
          await this.refreshContextBounded();
        }
        if (outcome.note) this.sendNote(outcome.note);
        return;
      }
      case "pause": {
        await this.enterPause();
        return;
      }
      case "resume": {
        if (this.status !== "paused") return;
        if (this.totalPausedNowMs() >= this.maxTotalPausedMs()) {
          this.clearPauseTimers();
          this.accruePause();
          this.pauseGeneration += 1;
          await this.end("inactive");
          return;
        }
        this.status = "resuming";
        this.pauseGeneration += 1;
        const pauseGen = this.pauseGeneration;
        this.clearPauseTimers();
        this.attachChain = this.attachChain.then(() =>
          this.resumeFromPause(pauseGen),
        );
        await this.attachChain;
        return;
      }
      case "end":
        await this.end("user");
        return;
      case "ping":
        this.send({ type: "pong", t: message.t });
        return;
      case "audio_stats":
        // What the phone's audio did: kept in the call's metrics (the latest report) and logged, at most ten a call.
        if (this.audioStatsReports >= 10) return;
        this.audioStatsReports += 1;
        this.clientAudio = message.stats;
        log.info({ event: "voice.client_audio_stats", callId: this.callId, stats: message.stats }, "The phone's audio counts");
        return;
      case "audio_issue":
        // The phone's microphone or speaker failed: recorded with the platform's code (at most a few a call), so a
        // call that fell back to text says why in the admin's incidents and the server log.
        if (this.audioIssues >= 5) return;
        this.audioIssues += 1;
        log.warn({ event: "voice.client_audio_failed", callId: this.callId, client: this.options.client ?? null, code: message.code }, "The phone's audio failed");
        this.recordIncident("client_audio_failed", { code: message.code, client: this.options.client ?? null });
        return;
      default:
        return;
    }
  }

  // ─── Requests ─────────────────────────────────────────────────────

  private beginRequest(audio = false): void {
    this.consecutiveCorrections = 0;
    if (this.protectedSpeech) this.suppressOldProtectedSpeech = true;
    this.discardProtectedSpeech();
    this.requestEpoch += 1;
    this.deps.brain.onUserRequest?.(this.requestEpoch, audio);
    this.previewGuard?.newRequest();
    if (this.deps.brain.awaitingConfirmation?.())
      this.previewGuard?.toolCalled();
    this.replyStarted();
    if (this.taskTimer) clearTimeout(this.taskTimer);
    const request = this.requestEpoch;
    this.taskTimer = setTimeout(() => {
      this.taskTimer = null;
      if (request !== this.requestEpoch || this.status !== "live") return;
      this.recordIncident("task_timeout", { request });
      this.send({
        type: "notice",
        kind: "degraded",
        message:
          this.pendingWrites > 0
            ? "العملية لسه بتتنفذ. متعيدش تسجيلها؛ هنتأكد من نتيجتها الأول."
            : "الرد أخد وقت أطول من المتوقع. تقدر تكمل بالكتابة في الشات أو تفتح مكالمة جديدة.",
      });
      if (this.pendingWrites === 0) void this.end("provider");
    }, this.deps.taskTimeoutMs ?? 90_000);
  }

  /** The call's words so far, as history for a fresh session: the latest lines, within a size the context can carry. */
  private historyForNewSession(limits = { lines: 16, chars: 6_000 }): Array<{
    role: "user" | "model";
    text: string;
  }> {
    const out: Array<{ role: "user" | "model"; text: string }> = [];
    let chars = 0;
    for (const line of [...this.transcript].reverse()) {
      if (line.role === "forgotten") continue;
      const text = line.text.replace(/\s+/g, " ").trim().slice(0, 600);
      if (!text) continue;
      if (out.length >= limits.lines || chars + text.length > limits.chars) break;
      chars += text.length;
      out.unshift({ role: line.role === "user" ? "user" : "model", text });
    }
    // History starts with the user's turn.
    while (out[0]?.role === "model") out.shift();
    return out;
  }

  private openModelSegment(): void {
    this.modelSegments.push({
      model: this.options.model,
      thinkingLevel: this.options.thinkingLevel ?? null,
      billedMs: 0,
      usage: emptyUsage(),
      toolCostUsd: 0,
    });
  }

  private segmentsNow(): Array<
    ModelSegment & { costUsd: number; billedSeconds: number }
  > {
    return this.modelSegments.map((segment, index) => {
      const billedMs =
        segment.billedMs +
        (index === this.modelSegments.length - 1 && this.connectedSince !== null
          ? Date.now() - this.connectedSince
          : 0);
      return {
        ...segment,
        billedMs,
        billedSeconds: billedMs / 1000,
        costUsd: usageCostUsd(segment.usage) + segment.toolCostUsd,
      };
    });
  }

  // ─── Engine events ────────────────────────────────────────────────

  private onEngineEvent(engine: VoiceEngine, event: EngineEvent): void {
    if (engine !== this.engine || this.status === "ended") return;
    switch (event.type) {
      case "audio": {
        if (this.suppressOldProtectedSpeech) return;
        this.speakingUtterance = true;
        this.replyStarted();
        this.modelBusy = true;
        this.lastActivity = Date.now();
        if (this.holdThisUtterance()) {
          const held = this.holdProtectedSpeech();
          held.audio.push(Buffer.from(event.pcm));
          held.bytes += event.pcm.length;
          this.checkProtectedSpeechSize();
          return;
        }
        this.discardProtectedSpeech();
        const verdict = this.activeSpeechGuard()?.audio(
          event.pcm,
          event.sampleRate,
          Date.now(),
        ) ?? { kind: "pass" as const };
        if (verdict.kind === "hold") this.armGuardTimer();
        if (verdict.kind === "release") this.releaseHeld(verdict);
        if (verdict.kind === "pass") this.playAudio(event.pcm);
        return;
      }
      case "input_transcript":
        this.lastActivity = Date.now();
        this.addTranscript("user", event.text);
        this.send({ type: "caption", role: "user", text: event.text });
        {
          const urgent = this.deps.brain.onUserWords?.(event.text);
          if (urgent) this.sendHelp(urgent);
        }
        return;
      case "output_transcript": {
        if (this.suppressOldProtectedSpeech) return;
        if (this.holdThisUtterance()) {
          const held = this.holdProtectedSpeech();
          held.words.push(event.text);
          held.chars += event.text.length;
          this.checkProtectedSpeechSize();
          return;
        }
        this.discardProtectedSpeech();
        const checkingPreview = Boolean(
          this.previewGuard && this.deps.brain.awaitingConfirmation?.(),
        );
        const verdict = this.activeSpeechGuard()?.words(
          event.text,
          Date.now(),
        ) ?? { kind: "pass" as const };
        if (verdict.kind === "drop" && checkingPreview) {
          this.recordIncident("done_claim_suppressed", {
            retried: verdict.retry,
          });
          if (verdict.retry)
            this.sendNote(
              this.deps.brain.unconfirmedDoneNote?.() ??
                "دي مسودة مستنية تأكيد. اقراها واسأل الأول.",
              true,
            );
          else {
            this.send({
              type: "notice",
              kind: "degraded",
              message: "التسجيل لسه مسودة. راجعها في التطبيق قبل أي تأكيد.",
            });
            void this.end("provider");
          }
        } else if (verdict.kind === "hold") this.armGuardTimer();
        else if (verdict.kind === "release") this.releaseHeld(verdict);
        else if (verdict.kind === "pass") this.assistantSaid(event.text);
        return;
      }
      case "tool_calls": {
        this.lineEndedDuringTools = false;
        // A held line that ends in a tool call was the model's lead-in («هأكد التسجيل دلوقتي»), never heard. Its
        // transcription runs behind its audio, so its last words still arrive after the call: dropped until the turn
        // closes, they no longer open the receipt that follows («دلوقتي.تمام، اتسجلت», 7% of evaluated replies).
        this.suppressOldProtectedSpeech = this.protectedSpeech !== null;
        this.discardProtectedSpeech();
        this.modelBusy = true;
        this.replyStarted();
        this.setState("thinking", this.deps.brain.waitDetail?.(event.calls));
        void this.runTools(event.calls);
        return;
      }
      case "working":
        this.providerWorking = true;
        this.modelBusy = true;
        // Still working after it stopped speaking, or on what the user just said: not listening. While the user is
        // talking the screen stays on them.
        if (
          (this.state === "listening" ||
            this.state === "awaiting_confirmation") &&
          Date.now() - this.lastClientAudioAt > 700
        ) {
          this.setState("thinking", this.stateDetail);
        }
        return;
      case "tool_cancel":
        for (const id of event.ids) {
          this.cancelledTools.add(id);
          this.toolAborts.get(id)?.abort();
        }
        return;
      case "interrupted":
        this.speakingUtterance = false;
        this.utteranceHeld = null;
        this.flushHeldResults();
        this.suppressOldProtectedSpeech = false;
        this.discardProtectedSpeech();
        this.replyStarted();
        this.previewGuard?.interrupted();
        this.send({ type: "interrupted" });
        return;
      case "generation_complete":
        this.utteranceHeld = null;
        if (this.suppressOldProtectedSpeech) { this.suppressOldProtectedSpeech = false; this.discardProtectedSpeech(); return; }
        this.finishProtectedSpeech();
        return;
      case "turn_complete": {
        this.speakingUtterance = false;
        this.utteranceHeld = null;
        if (this.runningTools > 0) this.lineEndedDuringTools = true;
        this.flushHeldResults();
        if (this.suppressOldProtectedSpeech) { this.suppressOldProtectedSpeech = false; this.discardProtectedSpeech(); }
        this.finishProtectedSpeech();
        const held = this.activeSpeechGuard()?.utteranceEnded(
          event.working === true,
        );
        if (held?.kind === "release") this.releaseHeld(held);
        this.utterances += 1;
        this.applySpeechCheck(this.deps.brain.onTurnEnd?.() ?? null);
        this.endIfQuiet();
        // A thinking session may stop speaking and keep working: until it says IDLE it is thinking.
        if (this.thinkingModel && this.state === "speaking")
          this.setState("thinking", this.stateDetail);
        return;
      }
      case "idle":
        this.providerWorking = false;
        // A tool is still running, or (the standard model, whose turn ends with the call) its answer is still owed:
        // the call is not listening while the answer is being prepared.
        if (this.runningTools > 0) return;
        this.endIfQuiet();
        if (this.replyOwed && !this.thinkingModel) return;
        this.replyStarted();
        this.modelBusy = false;
        if (this.taskTimer) clearTimeout(this.taskTimer);
        this.taskTimer = null;
        if (this.flushNotes()) return;
        this.setState(
          this.deps.brain.awaitingConfirmation?.()
            ? "awaiting_confirmation"
            : "listening",
        );
        return;
      case "usage": {
        this.context.add(event.usage);
        addUsage(this.usage, event.usage);
        this.deps.seat?.meter?.(event.usage);
        addUsage(
          this.modelSegments[this.modelSegments.length - 1].usage,
          event.usage,
        );
        this.checkCostBudget();
        return;
      }
      case "resumption":
        this.handle = event.handle;
        return;
      case "reconnecting":
        this.send({
          type: "notice",
          kind: "degraded",
          message: "الخط بيتظبط، ثانية واحدة.",
        });
        return;
      case "reconnected":
        return;
      case "closed":
        if (event.reason === "provider_quota" || event.reason === "provider_key") {
          const kind = event.reason === "provider_quota" ? "quota" : "key";
          void this.moveProject({ kind, reason: event.reason, detail: event.detail }).catch(() => this.end("provider"));
          return;
        }
        // The line did not come back on this project; the call goes on, on another one if there is one.
        if (this.status === "live" && this.deps.seat) {
          void this.moveProject({ kind: "fault", reason: event.cause ?? event.reason, detail: event.detail }).catch(() => this.end("provider"));
          return;
        }
        void this.end("provider");
        return;
      default:
        return;
    }
  }

  /** The session reasons in the background (gemini-4-live above MINIMAL): it reports IN_PROGRESS and IDLE itself. */
  private get thinkingModel(): boolean {
    return sessionThinks(this.options);
  }

  private playAudio(pcm: Buffer): void {
    if (this.speechEndedAt !== null) {
      this.firstAudioMs.push(Date.now() - this.speechEndedAt);
      this.speechEndedAt = null;
    }
    this.setState("speaking");
    // 24 kHz, 16-bit mono: 48 bytes a millisecond.
    this.playbackUntil = Math.max(Date.now(), this.playbackUntil) + pcm.length / 48;
    this.channel?.sendAudio(pcm);
  }

  /**
   * A time or money limit reached while the assistant is speaking lets it finish the sentence (bounded by the caller):
   * cutting a reply mid-word sounded like a dropped line. The end comes when its turn closes and the audio sent has
   * had time to play.
   */
  private endAfterSentence(reason: VoiceEndReason, mayWait: boolean): void {
    if (mayWait && (this.speakingUtterance || this.runningTools > 0)) {
      this.endWhenQuiet = reason;
      return;
    }
    void this.end(reason);
  }

  private endIfQuiet(): void {
    const reason = this.endWhenQuiet;
    if (!reason || this.speakingUtterance || this.runningTools > 0 || this.status !== "live") return;
    this.endWhenQuiet = null;
    const playing = Math.min(15_000, Math.max(0, this.playbackUntil - Date.now()));
    setTimeout(() => void this.end(reason), playing);
  }

  private activeSpeechGuard(): LostToolCallGuard | null {
    return this.previewGuard && this.deps.brain.awaitingConfirmation?.() ? this.previewGuard : null;
  }

  private holdThisUtterance(): boolean {
    if (this.utteranceHeld === null) this.utteranceHeld = Boolean(this.deps.brain.verifySpeechBeforePlayback?.());
    return this.utteranceHeld;
  }

  private holdProtectedSpeech(): NonNullable<CallSession["protectedSpeech"]> {
    if (!this.protectedSpeech) {
      this.protectedSpeech = { epoch: this.requestEpoch, audio: [], words: [], bytes: 0, chars: 0 };
      this.protectedSpeechTimer = setTimeout(() => this.failProtectedSpeech("timeout"), 30_000);
    }
    return this.protectedSpeech;
  }

  private checkProtectedSpeechSize(): void {
    if (this.protectedSpeech && (this.protectedSpeech.bytes > 3 * 1024 * 1024 || this.protectedSpeech.chars > 8_000))
      this.failProtectedSpeech("size");
  }

  private discardProtectedSpeech(): void {
    this.protectedSpeech = null;
    if (this.protectedSpeechTimer) clearTimeout(this.protectedSpeechTimer);
    this.protectedSpeechTimer = null;
  }

  private failProtectedSpeech(reason: string): void {
    this.discardProtectedSpeech();
    if (this.status !== "live") return;
    this.recordIncident("speech_verification_failed", { reason });
    this.send({ type: "notice", kind: "degraded", message: "مش قادرين نراجع الرد الصوتي دلوقتي. راجع اللي اتحفظ واللي لسه مسودة في التطبيق قبل أي تأكيد." });
    void this.end("provider");
  }

  /** The last transcription precedes generation_complete (Live API); no prefix is released unverified. */
  private finishProtectedSpeech(): void {
    const held = this.protectedSpeech;
    this.discardProtectedSpeech();
    if (!held || held.epoch !== this.requestEpoch || !this.deps.brain.verifySpeechBeforePlayback?.() || this.status !== "live") return;
    const text = held.words.join("");
    if (!text.trim()) { this.failProtectedSpeech("missing_transcript"); return; }
    if (this.deps.brain.claimsUnconfirmedDone?.(text)) {
      this.previewGuard?.toolCalled();
      const verdict = this.previewGuard?.words(text, Date.now());
      const retry = verdict?.kind === "drop" && verdict.retry;
      this.recordIncident("done_claim_suppressed", { retried: retry });
      if (retry) this.sendNote(this.deps.brain.unconfirmedDoneNote?.() ?? "دي مسودة مستنية تأكيد. اقراها واسأل الأول.", true);
      else this.failProtectedSpeech("unconfirmed_done");
      return;
    }
    if (!this.assistantSaid(text, true)) return;
    for (const pcm of held.audio) this.playAudio(pcm);
  }

  private assistantSaid(text: string, verified = false): boolean {
    let check = (verified ? this.deps.brain.onAssistantWords?.(text, false) : this.deps.brain.onAssistantWords?.(text))
      ?? (verified ? this.deps.brain.onTurnEnd?.() ?? null : null);
    if (verified && !check) {
      this.deps.brain.onAssistantPresented?.(text);
      check = this.deps.brain.onTurnEnd?.() ?? null;
    }
    if (verified && check) {
      this.recordIncident("speech_check_suppressed", { reason: check.kind ?? "spoken_number_mismatch", corrected: Boolean(check.note) });
      if (check.note) this.sendNote(check.note + " الكلام المرفوض لسه ما وصلش للمستخدم؛ قول النتيجة الصح مباشرة، من غير اعتذار أو «أنا قصدي» عن خطأ ما سمعوش.", true);
      else this.failProtectedSpeech("unverifiable_claim");
      return false;
    }
    this.addTranscript("assistant", text);
    this.send({ type: "caption", role: "assistant", text });
    this.applySpeechCheck(check);
    return true;
  }

  /** What the guard held turned out to be an answer: play and show it now, in order. */
  private releaseHeld(held: {
    audio: Array<{ pcm: Buffer }>;
    words: string[];
  }): void {
    if (this.guardTimer) clearTimeout(this.guardTimer);
    this.guardTimer = null;
    for (const chunk of held.audio) this.playAudio(chunk.pcm);
    for (const words of held.words) this.assistantSaid(words);
  }

  private armGuardTimer(): void {
    if (this.guardTimer) return;
    this.guardTimer = setTimeout(() => {
      this.guardTimer = null;
      const held = this.activeSpeechGuard()?.tick(Date.now() + 1);
      if (held?.kind === "release") this.releaseHeld(held);
      else if (this.activeSpeechGuard()?.holding) this.armGuardTimer();
    }, 900);
  }

  /**
   * The model owes an answer: every tool answer is in, or the user finished a turn. The wait starts now, not when the
   * tools were called, so a slow tool never sends the screen back to "listening" while it works; a tool call or the
   * first audio of the answer ends it. A model that then says nothing must not leave the user on silence or the
   * screen on "thinking" for ever: it is told once per request to answer, and that silence is recorded. gemini-4-live
   * can choose not to answer a turn at all (proactive audio is always on), so a user's «لا الغي» is covered as well.
   */
  private expectReply(after: "tool" | "turn" = "tool"): void {
    this.replyOwed = true;
    if (this.replyTimer) clearTimeout(this.replyTimer);
    const waitMs =
      (this.deps.replyWaitMs ?? 8_000) * (this.thinkingModel ? 2 : 1);
    this.replyTimer = setTimeout(() => {
      this.replyTimer = null;
      if (!this.replyOwed || this.status !== "live" || this.runningTools > 0)
        return;
      // Extended reasoning may legitimately continue after a tool result. Never interrupt IN_PROGRESS by timer.
      if (this.thinkingModel && this.providerWorking) {
        this.expectReply(after);
        return;
      }
      this.replyOwed = false;
      this.modelBusy = false;
      const nudge =
        this.nudgedRequest !== this.turns
          ? this.deps.brain.replyNudge?.(after)
          : undefined;
      this.recordIncident(after === "tool" ? "no_reply_after_tool" : "no_reply_after_turn", {
        waitedMs: waitMs,
        nudged: Boolean(nudge),
      });
      // The answers came back and the model said nothing: once per request it is told to answer, rather than the user
      // waiting on silence. A second silence ends the wait as before.
      if (nudge && this.engine) {
        this.nudgedRequest = this.turns;
        this.sendNote(nudge);
        this.setState("thinking", this.stateDetail);
        this.expectReply(after);
        return;
      }
      if (this.flushNotes()) return;
      this.setState(
        this.deps.brain.awaitingConfirmation?.()
          ? "awaiting_confirmation"
          : "listening",
      );
    }, waitMs);
  }

  /**
   * A note from the app to the model. It is a complete user turn, which stops whatever the model is saying, so an
   * ordinary note (a tap on a card, the time warning, a write's late outcome) waits until the model is idle; only a
   * note that must stop what is being said (a wrong number, "done" before consent) goes at once.
   */
  private sendNote(note: string, interrupt = false): void {
    if (!this.engine) return;
    const text = this.tagged(note);
    if (interrupt || !this.modelBusy) {
      this.modelBusy = true;
      this.engine.sendText(text);
      return;
    }
    this.notes.push(text);
  }

  private sendHelp(urgent: { note: string; card: VoiceCard }): void {
    this.send({ type: "card", card: urgent.card });
    this.sendNote(urgent.note, true);
  }

  private tagged(note: string): string {
    return this.deps.brain.appNote ? this.deps.brain.appNote(note) : note;
  }

  private async beforeWrite(draftId: string): Promise<boolean> {
    if (this.status !== "live") return false;
    if (this.deps.seat && (await this.deps.seat.hold(this.options.model).catch(() => false)) !== true) return false;
    if (this.ended) {
      const current = await this.deps.loadState(this.callId).catch(() => null);
      if (!current || current.owner === VOICE_INSTANCE_ID) await this.deps.seat?.release(this.options.model).catch(() => undefined);
      return false;
    }
    if (this.status !== "live" || !(await this.persistState())) return false;
    return this.deps.persistence.claimWrite
      ? this.deps.persistence.claimWrite(this.callId, draftId)
      : true;
  }

  /**
   * The records changed during this call: refresh the opening facts in the live session (`contextUpdate`) and in the
   * fact ledger, so neither the model nor the spoken-number check relies on figures that are no longer true.
   */
  private async refreshContext(options?: { preserveLatestBatch?: boolean }): Promise<void> {
    const engine = this.engine;
    if (!engine?.updateContext || !this.deps.brain.refreshInstruction) return;
    try {
      const instruction = await this.deps.brain.refreshInstruction(this.identity, this.options, options);
      if (instruction && engine === this.engine && this.status === "live") engine.updateContext({ systemInstruction: instruction });
    } catch (error) {
      log.warn({ event: "voice.context_refresh_failed", callId: this.callId, err: error }, "Call facts not refreshed");
    }
  }

  /** Awaits a context refresh up to 1.5 s so a write's reply sees live numbers without ever stalling on a slow DB. */
  private async refreshContextBounded(options?: { preserveLatestBatch?: boolean }): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        this.refreshContext(options),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, 1_500);
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Sends the tool answers held while the model finished its line, in the order they came back. */
  private flushHeldResults(): void {
    if (!this.heldResults.length) return;
    const held = this.heldResults.splice(0).filter((item) => item.engine === this.engine);
    if (!held.length || !this.engine) return;
    this.engine.sendToolResults(held.map((item) => item.result));
    this.expectReply();
  }

  /** Sends the notes held while the model was busy, as one turn. True when there were any. */
  private flushNotes(): boolean {
    if (!this.notes.length || !this.engine) return false;
    const text = this.notes.splice(0).join("\n");
    this.modelBusy = true;
    this.engine.sendText(text);
    this.setState("thinking");
    return true;
  }

  private replyStarted(): void {
    this.replyOwed = false;
    if (this.replyTimer) clearTimeout(this.replyTimer);
    this.replyTimer = null;
  }

  private applySpeechCheck(check: SpeechCheck | null): void {
    if (!check) return;
    this.recordIncident(check.kind ?? "spoken_number_mismatch", check.incident);
    // A correction stops the wrong sentence, at most once per user request so a disputed figure can never trap the
    // assistant in back-to-back self-interruption loops.
    if (check.note && this.consecutiveCorrections < 1) {
      this.consecutiveCorrections += 1;
      this.sendNote(check.note, true);
    }
  }

  /**
   * Runs the tools of one call from the model. Each answer goes back the moment it is ready: a quick read is not
   * held behind a slow one, and the model can speak about it while the other still works (Live tools are
   * NON_BLOCKING). The model only calls a tool with what it already has, so answers of one batch never depend on
   * each other.
   */
  private async runTools(calls: ToolCallRequest[]): Promise<void> {
    const engine = this.engine;
    const request = this.requestEpoch;
    this.runningTools += calls.length;
    await Promise.all(
      calls.map(async (call) => {
        const result = await this.runTool(call);
        // A read that answers a request the user has since replaced says so; a write's outcome is reported as it is.
        if (
          result &&
          request !== this.requestEpoch &&
          !this.deps.brain.writes?.(call.name)
        ) {
          result.response = {
            ...result.response,
            earlier_request: EARLIER_REQUEST_NOTE,
          };
        }
        this.runningTools = Math.max(0, this.runningTools - 1);
        const wrote = Boolean(result && result.response.ok === true && this.deps.brain.writes?.(call.name));
        if (wrote) await this.refreshContextBounded();
        else if (result && typeof result.response.records_changed === "string") {
          void this.refreshContext({ preserveLatestBatch: true });
        }
        if (
          !result ||
          !engine ||
          engine !== this.engine ||
          this.status !== "live" ||
          this.cancelledTools.has(call.id)
        )
          return;
        if (!(await this.persistState()) && this.status !== "live") return;
        if (this.speakingUtterance && !this.thinkingModel) this.heldResults.push({ engine, result });
        else {
          if (this.lineEndedDuringTools && !this.thinkingModel && !result.scheduling) {
            result.scheduling = "INTERRUPT";
            // Clear immediately so a second parallel tool finishing moments later never cuts off the first tool's reply.
            this.lineEndedDuringTools = false;
          }
          engine.sendToolResults([result]);
        }
        if (this.runningTools === 0) this.lineEndedDuringTools = false;
        if (this.runningTools === 0) this.expectReply();
      }),
    );
  }

  private async runTool(call: ToolCallRequest): Promise<ToolCallResult | null> {
    const segment = this.modelSegments[this.modelSegments.length - 1];
    this.toolCalls += 1;
    const abort = new AbortController();
    const startedAt = Date.now();
    const writes = this.deps.brain.writes?.(call.name) ?? false;
    if (writes) this.pendingWrites += 1;
    this.toolAborts.set(call.id, abort);
    const running = Promise.resolve()
      .then(async () => {
        if (writes && !(await this.persistState()))
          throw new Error("state_unavailable");
        abort.signal.throwIfAborted();
        const outcome = await this.deps.brain.runTool(call, {
          identity: this.identity,
          signal: abort.signal,
          beforeWrite: (id) => this.beforeWrite(id),
        });
        if (outcome.costUsd) {
          this.toolCostUsd += outcome.costUsd;
          segment.toolCostUsd += outcome.costUsd;
          this.checkCostBudget();
        }
        return outcome;
      })
      .finally(() => {
        if (writes) this.pendingWrites = Math.max(0, this.pendingWrites - 1);
      });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const defaultTimeoutMs = call.name === "analyze" ? 22_000 : 12_000;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(
        () => resolve("timeout"),
        this.deps.toolTimeoutMs ?? defaultTimeoutMs,
      );
    });
    const aborted = new Promise<"aborted">((resolve) =>
      abort.signal.addEventListener("abort", () => resolve("aborted")),
    );
    try {
      const first = await Promise.race([running, timedOut, aborted]);
      if (first === "timeout" && writes) {
        // A write that started may still land: never "failed", never "done" until it answers.
        this.recordIncident("tool_slow_write", { tool: call.name });
        void running.then(
          (outcome) => this.lateWriteOutcome(outcome),
          () => this.lateWriteOutcome(null),
        );
        return {
          id: call.id,
          name: call.name,
          response: {
            ok: false,
            error: "still_running",
            say: "العملية لسه بتتنفذ. قول إنك بتتأكد منها، ومتقولش إنها اتعملت ولا إنها فشلت لحد ما التطبيق يقولك.",
          },
        };
      }
      if (first === "timeout" || first === "aborted") {
        abort.abort();
        throw new Error(
          first === "timeout" ? "tool_timeout" : "tool_cancelled",
        );
      }
      const outcome = first;
      if (outcome.card?.kind === "draft" && outcome.card.status === "pending")
        this.previewGuard?.toolCalled();
      if (outcome.card) this.send({ type: "card", card: outcome.card });
      if (outcome.response.error === "unsure") this.settleLater();
      // The tool, how long it took and whether it answered; never its arguments or its answer (golden rule 10).
      // A tool's refusal is a short code ("missing_search"), which the logger keeps; on success there is none.
      const code =
        typeof outcome.response.error === "string"
          ? { code: outcome.response.error }
          : {};
      log.info(
        {
          event: "voice.tool",
          callId: this.callId,
          tool: call.name,
          ms: Date.now() - startedAt,
          ok: outcome.response.ok !== false,
          ...code,
        },
        "Tool answered",
      );
      return {
        id: call.id,
        name: call.name,
        response: outcome.response,
        scheduling: outcome.scheduling,
      };
    } catch (error) {
      const refusal = serverRefusal(error, this.identity.plan);
      if (refusal) {
        this.recordIncident("tool_refused", { tool: call.name, reason: refusal.reason });
        log.info(
          {
            event: "voice.tool",
            callId: this.callId,
            tool: call.name,
            ms: Date.now() - startedAt,
            ok: false,
            code: refusal.reason,
          },
          "Tool refused by policy",
        );
        return {
          id: call.id,
          name: call.name,
          response: {
            ok: false,
            error: refusal.reason,
            say: `قول للمستخدم السبب ده بوضوح وبجملة قصيرة، من غير تخمين: «${refusal.message}».`,
          },
        };
      }
      const reason =
        error instanceof Error && /^[a-z_]+$/.test(error.message)
          ? error.message
          : "tool_failed";
      if (reason !== "tool_cancelled")
        this.recordIncident("tool_error", { tool: call.name, reason });
      log.warn(
        {
          event: "voice.tool_failed",
          callId: this.callId,
          tool: call.name,
          ms: Date.now() - startedAt,
          reason,
          err: error,
        },
        "Tool failed",
      );
      return {
        id: call.id,
        name: call.name,
        response: {
          ok: false,
          error: reason,
          say: "مش قادر أجيب ده دلوقتي. قول للمستخدم كده بوضوح ومتخمنش.",
        },
      };
    } finally {
      if (timer) clearTimeout(timer);
      this.toolAborts.delete(call.id);
    }
  }

  /** A write that outran its time limit has answered: the card shows it, and the model hears it when it is idle. */
  private lateWriteOutcome(outcome: ToolRunOutcome | null): void {
    if (this.status === "ended") return;
    if (outcome?.card) this.send({ type: "card", card: outcome.card });
    // Still unknown: the model was told it is being checked, and hears the outcome once the records answer.
    if (outcome?.response.error === "unsure") return this.settleLater();
    const done = outcome?.response.ok === true;
    const what =
      typeof outcome?.response.done === "string"
        ? `: ${outcome.response.done}`
        : "";
    this.sendNote(
      done
        ? `(ملاحظة من التطبيق: العملية اللي كانت لسه بتتنفذ اتعملت${what}. قول ده في جملة قصيرة.)`
        : outcome?.response.error === "unknown_outcome"
          ? "(ملاحظة من التطبيق: مش مؤكد إن العملية اللي كانت لسه بتتنفذ اتحفظت. قول للمستخدم يبص على سجله قبل ما يعيدها.)"
          : "(ملاحظة من التطبيق: العملية اللي كانت لسه بتتنفذ ماتمتش. قول كده بوضوح واعرض تحاول تاني.)",
    );
  }

  /** Asks again after 3, 10 and 30 seconds about a write nobody knows the outcome of. */
  private settleLater(): void {
    const delay = [3_000, 10_000, 30_000][this.settleTries];
    if (this.settleTimer || delay === undefined || !this.deps.brain.settleWrites) return;
    this.settleTries += 1;
    this.settleTimer = setTimeout(() => {
      this.settleTimer = null;
      void this.settleWrites();
    }, delay);
    this.settleTimer.unref?.();
  }

  private async settleWrites(): Promise<void> {
    if (this.status !== "live" || !this.deps.brain.settleWrites) return;
    this.pendingWrites += 1;
    try {
      const { settled, left } = await this.deps.brain.settleWrites(this.identity, (id) => this.beforeWrite(id));
      for (const { card, note } of settled) {
        this.send({ type: "card", card });
        if (card.kind === "draft" && card.status === "executed") await this.refreshContextBounded();
        this.sendNote(note);
      }
      if (settled.length) await this.persistState();
      if (left) this.settleLater();
      else this.settleTries = 0;
    } catch (error) {
      log.warn({ event: "voice.settle_failed", callId: this.callId, err: error }, "A write's outcome was not found out");
      this.settleLater();
    } finally {
      this.pendingWrites = Math.max(0, this.pendingWrites - 1);
    }
  }

  // ─── Pause / Resume ───────────────────────────────────────────────

  private pauseTimeoutMs(): number {
    return this.deps.pauseTimeoutMs ?? PAUSE_TIMEOUT_MS;
  }

  private maxTotalPausedMs(): number {
    if (this.deps.maxTotalPausedMs !== undefined) return this.deps.maxTotalPausedMs;
    return this.deps.pauseTimeoutMs !== undefined
      ? this.deps.pauseTimeoutMs * 2
      : MAX_TOTAL_PAUSED_MS;
  }

  private maxPausesPerCall(): number {
    return this.deps.maxPausesPerCall ?? MAX_PAUSES_PER_CALL;
  }

  private totalPausedNowMs(now = Date.now()): number {
    return (
      this.totalPausedMs +
      (this.pausedAt !== null ? Math.max(0, now - this.pausedAt) : 0)
    );
  }

  private accruePause(now = Date.now()): void {
    if (this.pausedAt !== null) {
      this.totalPausedMs += Math.max(0, now - this.pausedAt);
      this.pausedAt = null;
    }
  }

  private clearPauseTimers(): void {
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = null;
    if (this.pauseRenewalTimer) clearInterval(this.pauseRenewalTimer);
    this.pauseRenewalTimer = null;
  }

  private async enterPause(): Promise<void> {
    if (this.status !== "live" && this.status !== "resuming") return;
    const wasResuming = this.status === "resuming";
    const now = Date.now();
    this.accrue();
    this.accruePause(now);
    this.pauseGeneration += 1;
    this.stopTicker();
    this.clearPauseTimers();
    this.closeEngine();

    const remainingPauseBudget = this.maxTotalPausedMs() - this.totalPausedMs;
    if (this.pauseCount >= this.maxPausesPerCall() || remainingPauseBudget <= 0) {
      await this.end("inactive");
      return;
    }

    this.pauseCount += 1;
    this.pausedAt = now;
    this.status = "paused";
    if (wasResuming && this.state === "paused" && this.stateDetail === undefined) {
      this.send({ type: "state", state: "paused" });
    } else {
      this.setState("paused");
    }
    void this.persistState();
    void this.checkpoint();
    const epoch = this.epoch;
    const pauseGen = this.pauseGeneration;
    const timeoutMs = Math.min(this.pauseTimeoutMs(), remainingPauseBudget);
    this.pauseTimer = setTimeout(
      () => void this.onPauseExpired(epoch, pauseGen),
      timeoutMs,
    );
    if (this.deps.seat) {
      this.pauseRenewalTimer = setInterval(() => {
        if (this.status !== "paused" || this.pauseGeneration !== pauseGen) return;
        void this.deps.seat?.hold(this.options.model).then((held) => {
          if (this.status !== "paused" || this.pauseGeneration !== pauseGen || held === true) return;
          this.clearPauseTimers();
          this.send(
            held === false
              ? { type: "notice", kind: "degraded", message: "مش قادرين نأمّن استمرار الاتصال دلوقتي. افتح مكالمة جديدة بعد شوية." }
              : this.seatRefusal(held),
          );
          void this.end("server");
        }).catch(() => undefined);
      }, PAUSE_SEAT_RENEWAL_MS);
      this.pauseRenewalTimer.unref?.();
    }
  }

  private async onPauseExpired(epoch: number, pauseGen: number): Promise<void> {
    if (
      this.status !== "paused" ||
      this.epoch !== epoch ||
      this.pauseGeneration !== pauseGen
    ) {
      return;
    }
    this.clearPauseTimers();
    await this.end("inactive");
  }

  private async resumeFromPause(pauseGen: number): Promise<void> {
    if (
      this.status !== "resuming" ||
      this.pauseGeneration !== pauseGen ||
      !this.channel?.open
    ) {
      return;
    }
    this.clearPauseTimers();
    if (!(await this.persistState())) {
      if (!this.ended && this.status === "resuming" && this.pauseGeneration === pauseGen) {
        this.send({
          type: "notice",
          kind: "degraded",
          message: "مش قادرين نرجّع الاتصال دلوقتي. افتح مكالمة جديدة بعد شوية.",
        });
        await this.end("server");
      }
      return;
    }
    if (
      this.status !== "resuming" ||
      this.pauseGeneration !== pauseGen ||
      !this.channel?.open
    ) {
      return;
    }
    this.setState("reconnecting");
    const seat = this.deps.seat
      ? await this.deps.seat.hold(this.options.model).catch(() => false as const)
      : true;
    if (
      this.status !== "resuming" ||
      this.pauseGeneration !== pauseGen ||
      !this.channel?.open
    ) {
      return;
    }
    if (seat !== true) {
      this.send(this.seatRefusal(seat));
      await this.end(seat === false ? "provider" : "server");
      return;
    }
    const generation = this.connectionGeneration;
    const connected = await this.connectEngine(true);
    if (
      this.status !== "resuming" ||
      this.pauseGeneration !== pauseGen ||
      !this.channel?.open
    ) {
      if (generation === this.connectionGeneration) this.closeEngine();
      return;
    }
    if (connected !== "ok") {
      this.send({
        type: "notice",
        kind: "degraded",
        message:
          connected === "quota"
            ? "المكالمات وصلت لحد الاستخدام المسموح دلوقتي. كمل بالكتابة في الشات، أو جرب بعد شوية."
            : "محرك الصوت مش متاح دلوقتي. تقدر تكمل بالكتابة في الشات.",
      });
      await this.end("provider");
      return;
    }
    this.accruePause();
    this.status = "live";
    this.connectedSince = Date.now();
    this.lastActivity = Date.now();
    this.setState(
      this.deps.brain.awaitingConfirmation?.()
        ? "awaiting_confirmation"
        : "listening",
    );
    this.modelBusy = true;
    this.engine?.sendText(
      this.tagged(
        this.deps.brain.openingNote(true, this.transcript.slice(-6)),
      ),
    );
    this.startTicker();
    await this.persistState();
  }

  // ─── Meter, limits and state ──────────────────────────────────────

  private startTicker(): void {
    this.stopTicker();
    this.lastCheckpoint = Date.now();
    this.ticker = setInterval(() => void this.tick(), 1_000);
  }

  private stopTicker(): void {
    if (this.ticker) clearInterval(this.ticker);
    this.ticker = null;
  }

  private billedNowMs(): number {
    return (
      this.billedMs +
      (this.connectedSince !== null ? Date.now() - this.connectedSince : 0)
    );
  }

  private accrue(): void {
    if (this.connectedSince !== null) {
      const elapsed = Date.now() - this.connectedSince;
      this.billedMs += elapsed;
      this.modelSegments[this.modelSegments.length - 1].billedMs += elapsed;
    }
    this.connectedSince = null;
  }

  private async tick(): Promise<void> {
    if (this.status !== "live") return;
    const billed = this.billedNowMs();
    const limitMs =
      this.options.maxSeconds * 1000 +
      (this.extended ? CONFIRMATION_GRACE_MS : 0);
    // A minute's warning, or a quarter of a short call (at least 15 seconds) so short calls are warned too.
    const warnBefore = Math.min(WARNING_BEFORE_MS, Math.max(15_000, (this.options.maxSeconds * 1000) / 4));
    if (!this.warned && this.options.maxSeconds >= 40 && billed >= this.options.maxSeconds * 1000 - warnBefore) {
      this.warnEnding(Math.round((this.options.maxSeconds * 1000 - billed) / 1000));
    }
    if (billed >= limitMs) {
      if (!this.extended && this.deps.brain.awaitingConfirmation?.()) {
        this.extended = true;
      } else {
        this.endAfterSentence("time_limit", billed < limitMs + 20_000);
        if (this.endWhenQuiet !== "time_limit") return;
      }
    }
    if (Date.now() - this.lastActivity >= (this.deps.inactiveMs ?? 150_000)) {
      await this.end("inactive");
      return;
    }
    if (
      Date.now() - this.lastCheckpoint >=
      (this.deps.checkpointMs ?? 15_000)
    ) {
      this.lastCheckpoint = Date.now();
      if (!(await this.persistState())) {
        // Released to another server: nothing to do here. Store unreachable: keep the call and try again; only a
        // store that stays down for about a minute ends it, with the time so far billed.
        if (this.status === "live" && this.storeFailures >= 4) await this.end("server");
        if (this.status !== "live") return;
      }
      const [, held] = await Promise.all([
        this.checkpoint(),
        this.deps.seat?.hold(this.options.model).catch(() => false),
      ]);
      if (held !== undefined && held !== true) {
        this.send(
          held === false
            ? { type: "notice", kind: "degraded", message: "مش قادرين نأمّن استمرار الاتصال دلوقتي. افتح مكالمة جديدة بعد شوية." }
            : this.seatRefusal(held),
        );
        await this.end("server");
      }
    }
  }

  /** What the user hears when the call has no seat: the real reason, never a generic line. */
  private seatRefusal(reason: false | "stopped" | "not_allowed"): VoiceServerMessage {
    if (reason === "stopped")
      return { type: "error", code: "kill_switch", message: "المكالمات الصوتية متوقفة مؤقتاً. تقدر تكمل بالكتابة في الشات.", fallback: "chat" };
    if (reason === "not_allowed")
      return { type: "error", code: "not_allowed", message: "المكالمة الصوتية مش متاحة في باقتك دلوقتي.", fallback: "chat" };
    return { type: "error", code: "provider_unavailable", message: "كل الخطوط مشغولة دلوقتي. جرب كمان دقيقة، أو كمل بالكتابة في الشات.", fallback: "chat" };
  }

  private warnEnding(secondsLeft: number): void {
    this.warned = true;
    this.send({
      type: "notice",
      kind: "time_warning",
      secondsLeft,
      message: secondsLeft >= 50 ? "فاضل حوالي دقيقة على نهاية المكالمة." : `فاضل حوالي ${Math.max(10, Math.round(secondsLeft / 5) * 5)} ثانية على نهاية المكالمة.`,
    });
    this.sendNote(
      "(ملاحظة من التطبيق، مش من المستخدم: وقت المكالمة قرب يخلص. لو فيه حاجة مهمة مفتوحة خلّصها، " +
        "وقول للمستخدم بجملة قصيرة إن الوقت قرب يخلص. متبدأش موضوع جديد.)",
    );
  }

  private checkCostBudget(): void {
    const budget = this.options.costBudgetUsd;
    if (budget === null || this.status !== "live") return;
    const cost = this.costUsd();
    if (!this.warned && cost >= budget * 0.85) this.warnEnding(60);
    if (cost >= budget && !this.deps.brain.awaitingConfirmation?.())
      this.endAfterSentence("daily_cost_cap", cost < budget * 1.15);
  }

  private setState(state: VoiceCallState, detail?: VoiceWaitDetail): void {
    if (this.state === state && this.stateDetail === detail) return;
    this.state = state;
    this.stateDetail = detail;
    this.send(
      detail ? { type: "state", state, detail } : { type: "state", state },
    );
  }

  private send(message: VoiceServerMessage): void {
    if (this.channel?.open) this.channel.sendJson(message);
  }

  private addTranscript(role: TranscriptLine["role"], text: string): void {
    const last = this.transcript[this.transcript.length - 1];
    if (last && last.role === role) last.text = `${last.text}${text}`;
    else this.transcript.push({ role, text });
    let total = this.transcript.reduce(
      (sum, line) => sum + line.text.length,
      0,
    );
    while (total > TRANSCRIPT_MAX_CHARS && this.transcript.length > 1) {
      total -= this.transcript.shift()!.text.length;
    }
  }

  private recordIncident(
    kind: string,
    detail: Record<string, string | number | boolean | null>,
  ): void {
    this.incidents += 1;
    void this.deps.persistence.incident(this.identity, kind, detail);
  }

  /** The live model's tokens at Google's rates, plus what the tools' text models cost. */
  private costUsd(): number {
    return Number((usageCostUsd(this.usage) + this.toolCostUsd).toFixed(8));
  }

  private metrics(): Record<string, unknown> {
    return {
      ...(this.deps.brain.usageCounts?.() ?? {}),
      ...(this.clientAudio ? { clientAudio: this.clientAudio } : {}),
      thinkingLevel: this.options.thinkingLevel,
      utterances: this.utterances,
      requestEpoch: this.requestEpoch,
      previewRecovery: this.previewGuard?.snapshot(),
      modelSegments: this.segmentsNow(),
      context: this.context.snapshot(),
      toolCostUsd: this.toolCostUsd,
      firstAudioMs: {
        count: this.firstAudioMs.length,
        p50: percentile(this.firstAudioMs, 0.5),
        p95: percentile(this.firstAudioMs, 0.95),
      },
    };
  }

  private progress() {
    return {
      billedSeconds: Math.ceil(this.billedNowMs() / 1000),
      turns: this.turns,
      toolCalls: this.toolCalls,
      incidents: this.incidents,
      reconnects: this.reconnects,
      tokens: this.usage,
      costUsd: this.costUsd(),
      metrics: this.metrics(),
    };
  }

  private async checkpoint(): Promise<void> {
    if (this.status === "ended" || this.status === "starting") return;
    try {
      await this.deps.persistence.checkpoint(this.callId, {
        status: this.status === "live" ? "live" : "reconnecting",
        ...this.progress(),
      });
    } catch (error) {
      log.warn(
        { event: "voice.checkpoint_failed", callId: this.callId, err: error },
        "Checkpoint not written",
      );
    }
  }

  private stored(): StoredCall {
    return {
      savedAt: Date.now(),
      identity: this.identity,
      options: this.options,
      resumeTokenHash: this.resumeTokenHash,
      handle: this.handle,
      owner: VOICE_INSTANCE_ID,
      epoch: this.epoch,
      revision: this.stateRevision,
      billedMs: this.billedNowMs(),
      turns: this.turns,
      utterances: this.utterances,
      requestEpoch: this.requestEpoch,
      previewRecovery: this.previewGuard?.snapshot(),
      toolCalls: this.toolCalls,
      incidents: this.incidents,
      reconnects: this.reconnects,
      usage: this.usage,
      toolCostUsd: this.toolCostUsd,
      firstAudioMs: this.firstAudioMs.slice(-50),
      transcript: this.transcript,
      warned: this.warned,
      brain: this.deps.brain.snapshot?.() ?? null,
      modelSegments: this.segmentsNow().map((segment) => ({ ...segment })),
      context: this.context.snapshot(),
      totalPausedMs: this.totalPausedMs,
      pauseCount: this.pauseCount,
      pausedAt: this.pausedAt,
    };
  }

  private async persistState(): Promise<boolean> {
    if (this.status === "ended") return false;
    if (!this.resumeTokenHash) return true;
    try {
      this.stateRevision += 1;
      const saved = await this.deps.saveState(this.callId, this.stored());
      if (saved === false || saved === "superseded") {
        this.releaseLocally();
        return false;
      }
      if (saved === "unavailable") {
        this.storeFailures += 1;
        log.warn({ event: "voice.state_store_unavailable", callId: this.callId, failures: this.storeFailures }, "Call state store unreachable");
        return false;
      }
      this.storeFailures = 0;
      return true;
    } catch (error) {
      this.storeFailures += 1;
      log.warn(
        { event: "voice.state_save_failed", callId: this.callId, err: error },
        "Call state not saved",
      );
      return false;
    }
  }

  private closeEngine(): void {
    this.suppressOldProtectedSpeech = false;
    this.discardProtectedSpeech();
    this.connectionGeneration += 1;
    for (const engine of this.pendingEngines) engine.close();
    this.pendingEngines.clear();
    this.providerWorking = false;
    this.replyStarted();
    if (this.guardTimer) clearTimeout(this.guardTimer);
    this.guardTimer = null;
    this.previewGuard?.interrupted();
    this.notes = [];
    this.heldResults = [];
    this.speakingUtterance = false;
    this.runningTools = 0;
    this.modelBusy = false;
    for (const abort of this.toolAborts.values()) abort.abort();
    this.engine?.close();
    this.engine = null;
  }

  /** Ends the call once: stops the meter, writes the final row, hands the words to the post-call summary. */
  async end(
    reason: VoiceEndReason,
    options: { failed?: boolean } = {},
  ): Promise<void> {
    if (this.status === "ended") return;
    // A delayed end on the old socket must not finalize or tombstone the new owner's call.
    if (this.resumeTokenHash) {
      const owner = await this.currentOwner();
      // Another server owns it, or already ended it (a tombstone): it is not ours to finalize.
      if (owner === "other" || owner === "closed") {
        this.releaseLocally();
        return;
      }
    }
    if (this.ended) return;
    this.accrue();
    this.accruePause();
    this.pauseGeneration += 1;
    const wasStarted = this.status !== "starting";
    this.status = "ended";
    if (this.taskTimer) clearTimeout(this.taskTimer);
    this.taskTimer = null;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = null;
    this.stopTicker();
    this.clearPauseTimers();
    if (this.graceTimer) clearTimeout(this.graceTimer);
    this.closeEngine();

    const hasWords = this.transcript.some(
      (line) => line.role === "user" && line.text.trim().length > 0,
    );
    const progress = this.progress();
    let keepTranscript = true;
    try {
      const final = await this.deps.persistence.finalize(this.callId, {
        ...progress,
        endReason: reason,
        memoryStatus: hasWords ? "pending" : "empty",
        failed: Boolean(options.failed) || !wasStarted,
      });
      keepTranscript = final?.keepTranscript !== false;
    } catch (error) {
      keepTranscript = false;
      log.error(
        { event: "voice.finalize_failed", callId: this.callId, err: error },
        "Final call row not written",
      );
    }
    if (hasWords && keepTranscript) {
      const forgotten = (this.deps.brain.forgotten?.() ?? [])
        .filter(Boolean)
        .map((text) => ({ role: "forgotten" as const, text }));
      await this.deps
        .saveTranscript(this.callId, [...this.transcript, ...forgotten])
        .catch(() => undefined);
    }
    await this.deps.deleteState(this.callId).catch(() => undefined);
    this.heldModels.add(this.options.model);
    for (const model of this.heldModels)
      await this.deps.seat?.release(model).catch(() => undefined);
    this.heldModels.clear();

    // The end card says what happened: a write still unknown is looked up once more, and nothing new is written.
    await this.deps.brain.settleWrites?.(this.identity, null).catch(() => undefined);
    const summary = this.deps.brain.summary?.() ?? { done: [], notDone: [] };
    this.send({
      type: "ended",
      reason,
      summary: { ...summary, billedSeconds: progress.billedSeconds },
    });
    this.channel?.close(1000);
    this.channel = null;
    log.info(
      {
        event: "voice.call_ended",
        callId: this.callId,
        reason,
        billedSeconds: progress.billedSeconds,
        turns: this.turns,
        toolCalls: this.toolCalls,
      },
      "Call ended",
    );
    this.deps.onEnded?.(this.callId, reason);
  }
}
