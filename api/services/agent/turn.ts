/**
 * One assistant turn in a text channel: the model reads, calculates and writes through the call's tools until it can
 * answer, at most `maxSteps` steps; its words stream through the number guard; what the tools return becomes cards.
 *
 * The turn keeps the call's guarantees: every figure comes from a tool or the user's facts (the guard holds the rest
 * back), a write waits for the user's yes except a recording the reader found clear (the owner's auto-save for text
 * channels), and a draft confirmed by a tap or a typed yes passes the same gate as the call's spoken one.
 *
 * What a turn wrote outlives its answer. It is kept (`keep`) before and after each write, so when the model fails
 * later in the turn the answer still says what was saved, with its receipt; and when the server stops in the middle,
 * the same message sent again (`begun`) is answered from what was kept, without doing the work a second time.
 */
import { createHash } from "node:crypto";
import type { AppLanguage } from "../../../contracts/app-language";
import type { AgentBlock } from "../../../contracts/agent-blocks";
import type { VoiceCard } from "../../../contracts/voice-protocol";
import { recordAiLedger } from "../../lib/ai-ledger";
import { businessDateKey } from "../../lib/app-time";
import { createLogger } from "../../lib/log";
import { translateText } from "../../lib/messages/translate";
import { getProfileSnapshot } from "../finance-semantic-layer";
import { getFinanceCacheGen } from "../finance-semantic-layer/cache";
import { claimsActed, claimsDone, claimsDoneInEnglish } from "../voice/brain/claims";
import { DraftBook, type Draft } from "../voice/brain/drafts";
import { FactLedger } from "../voice/brain/facts";
import { VOICE_TOOLS } from "../voice/brain/index";
import { loadCallSnapshot } from "../voice/brain/snapshot";
import { appHelpTopicTool } from "../voice/brain/tools/app-help";
import { analyzeTextTool } from "../voice/brain/tools/analyze";
import { memoryToolNoAnswer } from "../voice/brain/tools/memory";
import { settleUnanswered } from "../voice/brain/tools/record";
import type { PendingVoiceClarification, ToolContext, VoiceTool } from "../voice/brain/tools/types";
import type { CallIdentity } from "../voice/gateway/call-session";
import { alertsTold, noteAlertsTold, toldNote } from "./alerts";
import { amendReceiptTool } from "./amend-receipt";
import { agentApp } from "./app";
import { exploreEntriesTool, type ExploreOutcome } from "./explore-entries";
import { formatAmount, NumberGuard, noteUserNumbers, type GuardStats, type HeldText } from "./guard";
import { agentContext, agentInstructions } from "./instructions";
import type { PersonaId } from "../personas";
import { AgentModelError, agentModelStep } from "./model";
import { loadStarterContext } from "./starters/context";
import { nextQuestions } from "./starters/next";
import { markStarterUsed, matchStarter } from "./starters/pick";
import { prepareStarter } from "./starters/prepare";
import type { AgentChannel, AgentEventSink, AgentStepAnswer, AgentTurnItem } from "./types";

const log = createLogger("agent");

/** What a conversation carries from one turn to the next, kept in its metadata. */
export interface AgentState {
  ledger?: ReturnType<FactLedger["snapshot"]>;
  drafts?: ReturnType<DraftBook["snapshot"]>;
  pendingClarification?: PendingVoiceClarification | null;
  openClarifications?: number[];
  recordsSeen?: number | null;
  /**
   * Reused across turns while the user's ledger generation and Cairo day stay unchanged: avoids re-running 12
   * snapshot queries on every message and keeps [fN] refs byte-identical so provider prompt caching hits.
   */
  cachedSnapshot?: {
    gen: number;
    day: string;
    text: string;
    firstName: string | null;
  } | null;
  /** The questions already suggested in this conversation: none is suggested twice. */
  offered?: string[];
  /** The route the conversation's last answer came from. */
  route?: { provider: string; model: string };
  /** When the person was asked for an amount and has not given one yet (`ToolContext.amountAsked`). */
  amountAsked?: number;
  /** Entries deleted here, kept for the undo on their card; `restoredAs` once it brought one back. */
  removed?: Array<NonNullable<ToolContext["removed"]>[number] & { restoredAs?: number }>;
}

/** What a turn has done so far, kept while it runs so that it is never lost and never done twice. */
export interface TurnProgress {
  /** The cards shown so far, receipts among them. */
  blocks: AgentBlock[];
  /** The drafts this turn carried out. */
  drafts: string[];
  /** The entries it corrected or deleted. */
  amended: AgentTurnResult["amended"];
}

export interface AgentTurnInput {
  user: { id: number; type: "oauth" | "local"; plan: string; role: string };
  /** The assistant answering (decision 0085); Loji when not given. */
  persona?: PersonaId;
  /** The language this answer is written in (language.ts); Arabic when not given. */
  language?: AppLanguage;
  channel: AgentChannel;
  conversationId: number;
  message: string;
  /** The message is the words of a voice note (WhatsApp), not typed. */
  spoken?: boolean;
  /** Why no model may be called (a limit is reached), in the user's words: said when code has no answer of its own. */
  modelRefused?: string;
  /** The latest turns of the conversation, oldest first, without the new message. */
  history: Array<{ role: "user" | "assistant"; content: string }>;
  summary?: string | null;
  state?: AgentState | null;
  signal: AbortSignal;
  sink: AgentEventSink;
  /** The message's own key: the same message sent again carries the same one, and what it saves is kept under it. */
  messageKey?: string;
  /** What an earlier answer to this same message did before it was cut off. */
  begun?: TurnProgress | null;
  /** Keeps what the turn has done so far, before and after each write. */
  keep?: (progress: TurnProgress, state: AgentState) => Promise<void>;
  maxSteps: number;
  maxOutputTokens: number;
  undoMinutes?: number;
  analysis: { maxLevel: "off" | "low" | "medium" | "high"; perCall: number };
  now?: () => Date;
}

export interface AgentTurnUsage {
  steps: number;
  promptTokens: number;
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
  toolCostUsd: number;
  provider?: string;
  model?: string;
}

export interface AgentTurnResult {
  text: string;
  blocks: AgentBlock[];
  state: AgentState;
  usage: AgentTurnUsage;
  guard: GuardStats;
  toolsUsed: string[];
  recordedExpenseIds: number[];
  ledgerChanged: boolean;
  /** Entries a correction changed or deleted: the receipts already shown are brought in line. */
  amended: Array<{ expenseId: number; amount?: number; deleted?: boolean }>;
  /** What the user asked to forget in this turn: the memory written after it leaves it out. */
  forgotten: string[];
  /** How the answer was reached, for the console's quality figures: never words, only a suggested question's id. */
  quality: { repaired: boolean; retriedEmpty: boolean; fallback: boolean; interrupted?: boolean; starter?: string };
}

/**
 * The tools of the text channels: the call's, adapted for text (guide by topic enum, memory without voice onboarding
 * `answer`, analyze without voice filler). Static across turns so provider prompt caches always hit.
 */
export const AGENT_TOOLS: VoiceTool[] = [
  ...VOICE_TOOLS.map((tool) => {
    if (tool.declaration.name === "app_help") return appHelpTopicTool;
    if (tool.declaration.name === "memory") return memoryToolNoAnswer;
    if (tool.declaration.name === "analyze") return analyzeTextTool;
    return tool;
  }),
  // Text channels save a clear recording at once, so a correction is an edit of what was saved.
  amendReceiptTool,
  // «أكبر عملية»، «كام مرة»، «من أول ما بدأت»: what money_query's fixed metrics do not answer.
  exploreEntriesTool,
];

const STATUS_BY_TOOL: Record<string, "looking_up" | "analyzing" | "saving" | "guide" | "market" | "memory" | "thinking"> = {
  money_query: "looking_up",
  explore_entries: "looking_up",
  calculate: "thinking",
  analyze: "analyzing",
  record_draft: "saving",
  amend_receipt: "saving",
  change_draft: "saving",
  confirm: "saving",
  cancel: "saving",
  memory: "memory",
  app_help: "guide",
  market: "market",
};

/**
 * A fact a tool returned carries its spoken form for the call; text channels write figures by ref instead, so the
 * spoken forms are left out (the value stays: the model needs it to judge and compare).
 */
function forTextModel(value: unknown, depth = 0): unknown {
  if (depth > 8) return value;
  if (Array.isArray(value)) return value.slice(0, 40).map((item) => forTextModel(item, depth + 1));
  if (!value || typeof value !== "object") return value;
  const record = value as Record<string, unknown>;
  const isFact = typeof record.ref === "string";
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(record)) {
    if (isFact && key === "say") continue;
    if (key === "said_as" || key === "total_say") continue;
    out[key] = forTextModel(item, depth + 1);
  }
  return out;
}

const MAX_TOOL_CHARS = 9_000;

function toolResponse(response: Record<string, unknown>): Record<string, unknown> {
  const cleaned = forTextModel(response) as Record<string, unknown>;
  const text = JSON.stringify(cleaned);
  if (text.length <= MAX_TOOL_CHARS) return cleaned;
  // A very long read keeps its first part, said to be cut, rather than overflowing the prompt.
  return { ok: cleaned.ok ?? true, truncated: true, partial: text.slice(0, MAX_TOOL_CHARS) };
}

/** A receipt's title from its draft's: «تسجيل عمليتين» was the plan, «اتسجل: عمليتين» is what happened. */
function receiptTitle(draftTitle: string): string {
  if (draftTitle === "تسجيل مصروف" || draftTitle === "اتسجل: مصروف") return "اتسجل";
  return draftTitle.startsWith("تسجيل ") ? `اتسجل: ${draftTitle.slice("تسجيل ".length)}` : draftTitle;
}

/** The card a tool answer shows, as an agent block (the call's cards are the same shape). */
function blockOf(card: VoiceCard | undefined, draft: Draft | undefined, undoUntil: string): AgentBlock | null {
  if (!card) return null;
  if (card.kind === "draft" && draft && draft.kind === "expenses" && draft.status === "executed" && draft.resultIds?.length) {
    return {
      kind: "receipt",
      title: receiptTitle(draft.title),
      items: draft.lines
        .filter((line) => line.amount !== undefined)
        .map((line) => ({ label: line.label, amount: line.amount!, ...(line.detail ? { category: line.detail } : {}) })),
      expenseIds: draft.resultIds,
      undoUntil,
    };
  }
  return card;
}

/**
 * «تحب نراجع حاجة معينة؟»، «محتاج حاجة تانية؟»: a closing question that offers nothing. The instructions forbid it and
 * the small model still ends with one; the next questions are under the answer already.
 */
const EMPTY_OFFER =
  /^\s*(?:(?:و?لو |هل )?(?:تحب|تحبي|عايز|عايزة|حابب)\s+(?:ن(?:راجع|بص|شوف|تكلم|كمل|عرف)|(?:أ|ا)(?:قولك|وضحلك|شرحلك)\s+(?:أكتر|اكتر|تفاصيل|أي|اي))[^.!?؟]*|(?:في|فيه|محتاج|محتاجة|عايز|عايزة)\s+(?:أي |اي )?حاج[ةه] تاني[ةه][^.!?؟]*|(?:is there )?anything else[^.!?]*|let me know if[^.!?]*|would you like (?:me )?to (?:review|look at|know more|see more)[^.!?]*|do you want (?:me )?to (?:review|look at|know more|see more)[^.!?]*)[.!?؟]?\s*$/i;

/** Tools that change something, so an answer after one of them may say it did. */
const WRITING_TOOLS = new Set(["record_draft", "change_draft", "confirm", "cancel", "amend_receipt", "memory"]);

/** A provider's word for a reply cut at its output limit (Gemini, OpenAI-shaped, Anthropic). */
const TRUNCATED = /^(?:MAX_TOKENS|length|max_tokens)$/i;

/**
 * The one repair a turn may make when the guard held part of its answer back: the model is told which figures nothing
 * backs and continues from what the reader already saw. Never shown to the user, never logged.
 */
function repairNote(held: HeldText, shown: string): string {
  const why = [
    held.numbers.length ? `الأرقام دي مش من أداة ولا من كلام المستخدم: ${held.numbers.map((n) => formatAmount(n)).join("، ")}` : "",
    held.unknownRefs.length ? `الـrefs دي مش موجودة: ${held.unknownRefs.join("، ")}` : "",
    ...held.reasons,
  ]
    .filter(Boolean)
    .join("؛ ");
  const seen = shown.trim()
    ? `المستخدم شاف لحد دلوقتي بس: «${shown.trim().slice(-500)}». كمّل بعده مباشرة، ومتكررش ولا جملة منه.`
    : "المستخدم لسه ماشافش أي كلمة من ردك: اكتب الرد كله من الأول.";
  return (
    `[رسالة داخلية من التطبيق، المستخدم مش شايفها ومقالهاش: الجزء ده من ردك اتمنع: «${held.text.trim().slice(0, 600)}». ${why}. ` +
    `${seen} اكتب كل رقم بالـref بتاعه {{fN}}، أو احسبه بـ calculate، أو اقرأه بأداة، أو قول الجملة من غير الرقم؛ لو مفيش ` +
    "مصدر للرقم، قول إنك مش متأكد منه بدل ما تخمّن. متردش على الرسالة دي، ومتعتذرش، ومتقولش «معاك حق»: كلامك رايح للمستخدم كأن مفيش انقطاع.]"
  );
}

/** The app's own notes to the model are in Arabic; an English answer goes on in English after them. */
const IN_ENGLISH_STILL: Record<AppLanguage, string> = { ar: "", en: " (Keep writing in English.)" };

/** The guide's topic and steps in English, so the answer names the screens the reader sees. */
function guideInEnglish(response: Record<string, unknown>): Record<string, unknown> {
  const { topic, steps } = response;
  return {
    ...response,
    ...(typeof topic === "string" ? { topic: translateText(topic, "en") } : {}),
    ...(Array.isArray(steps) ? { steps: steps.map((step) => (typeof step === "string" ? translateText(step, "en") : step)) } : {}),
  };
}

/** Words compared for a repeat: no punctuation, no spacing, no bullets. */
function sentenceKey(text: string): string {
  return text.replace(/[\s*•\-.,،!?؟:«»"()]+/g, "");
}

const isSaved = (block: AgentBlock): boolean => block.kind === "receipt" && !block.deleted;

/**
 * What the answer says when something was done and the rest of it could not be written: what was recorded, and that
 * nothing else in the message was. `unsure` when a write of it still has no answer.
 */
function interruptedText(blocks: AgentBlock[], done: boolean, unsure: boolean, language: AppLanguage): string {
  const saved = blocks.filter(isSaved);
  const recorded = saved.length ? `${receiptSentence(saved, language)} ` : "";
  if (unsure || !done) {
    return recorded + translateText(
      recorded
        ? "ومش قادرين نتأكد دلوقتي من باقي اللي طلبته. بص على حساباتك بعد شوية قبل ما تبعته تاني."
        : "مش قادرين نتأكد دلوقتي إن اللي طلبته اتسجل. ابعت نفس الرسالة تاني بعد شوية، ومش هتتسجل مرتين.",
      language,
    );
  }
  return recorded + translateText(
    recorded
      ? "مقدرتش أكمل باقي الرد. ده بس اللي اتسجل: لو كان في رسالتك مصروف تاني أو سؤال، ابعته لوحده."
      : "نفّذت طلبك أو جزء منه، ومقدرتش أكمل الرد. راجع اللي اتعمل، ولو في حاجة ناقصة ابعتها لوحدها.",
    language,
  );
}

/** "اتسجل: 120 جنيه مواصلات، و45 جنيه قهوة." from the receipts of this turn, with figures from the facts. */
function receiptSentence(receipts: AgentBlock[], language: AppLanguage): string {
  const items = receipts.flatMap((block) => (block.kind === "receipt" ? block.items : []));
  if (language === "en") {
    return items.length ? `Recorded: ${items.map((item) => `EGP ${formatAmount(item.amount)} ${item.label}`).join(", ")}.` : "Recorded.";
  }
  const parts = items.map((item) => `${formatAmount(item.amount)} جنيه ${item.label}`);
  return parts.length ? `اتسجل: ${parts.join("، و")}.` : "اتسجل.";
}

function callIdentity(input: AgentTurnInput): CallIdentity {
  return {
    callId: `${input.channel}:${input.conversationId}`,
    userId: input.user.id,
    userType: input.user.type,
    plan: input.user.plan,
    role: input.user.role,
  };
}

function tierOf(plan: string): "free" | "pro" | "ultra" {
  return plan === "ultra" ? "ultra" : plan === "pro" ? "pro" : "free";
}

export async function runAgentTurn(input: AgentTurnInput): Promise<AgentTurnResult> {
  const now = input.now ?? (() => new Date());
  const language = input.language ?? "ar";
  const identity = callIdentity(input);
  const ledger = new FactLedger();
  // A typed answer can come minutes later; the action runtime keeps its drafts for 30 minutes too.
  const drafts = new DraftBook(() => now().getTime(), 30 * 60_000);
  ledger.restore(input.state?.ledger);
  drafts.restore(input.state?.drafts);
  const pendingClarification = { current: input.state?.pendingClarification ?? null };
  const amountAsked = { at: input.state?.amountAsked ?? null };
  const openClarifications = input.state?.openClarifications ? [...input.state.openClarifications] : [];
  const records = { seen: input.state?.recordsSeen ?? null };
  const analysis = { ...input.analysis, used: 0 };
  const turnStartedAt = now().getTime();
  const begun = input.begun ?? null;
  const amended: AgentTurnResult["amended"] = [...(begun?.amended ?? [])];
  // A deleted entry is kept only as long as its undo works.
  const undoMs = Math.max(1, input.undoMinutes ?? 10) * 60_000;
  const removed = (input.state?.removed ?? []).filter((entry) => turnStartedAt - entry.at <= undoMs);
  // Everything carried out before this message; what is carried out from here on is this turn's own.
  const doneBefore = new Set(
    drafts
      .snapshot()
      .drafts.filter((draft) => draft.status === "executed" && !begun?.drafts.includes(draft.id))
      .map((draft) => draft.id),
  );
  const carriedOut = () => drafts.snapshot().drafts.filter((draft) => draft.status === "executed" && !doneBefore.has(draft.id));
  const blocks: AgentBlock[] = [];
  const show = (block: AgentBlock) => {
    blocks.push(block);
    input.sink({ type: "block", block });
  };
  let salaryDayPromise: Promise<number | undefined> | null = null;
  const ctx: ToolContext = {
    identity,
    channel: input.channel,
    ...(input.spoken ? { spoken: true } : {}),
    renderMode: "text",
    ledger,
    drafts,
    app: agentApp(),
    signal: input.signal,
    now,
    openClarifications,
    pendingClarification,
    amountAsked,
    records,
    coach: true,
    forgotten: [],
    amended,
    removed,
    undoMinutes: input.undoMinutes ?? 10,
    ...(input.messageKey
      ? {
          message: {
            key: createHash("sha256").update(`${input.user.type}:${input.user.id}:${input.messageKey}`).digest("base64url").slice(0, 24),
            startedAt: turnStartedAt,
            used: new Map<number, number>(),
          },
        }
      : {}),
    // Kept as "started" before the write goes out: a server that stops right after it leaves a draft to look up.
    ...(input.keep ? { beforeWrite: async () => (await keepProgress(), true) } : {}),
    analysis,
    salaryDay: () => {
      if (!salaryDayPromise) {
        salaryDayPromise = getProfileSnapshot({ userId: input.user.id, userType: input.user.type })
          .then((profile) => profile.salaryDay)
          .catch(() => undefined);
      }
      return salaryDayPromise;
    },
  };

  let cachedSnapshot: AgentState["cachedSnapshot"] = input.state?.cachedSnapshot ?? null;
  let pinned = input.state?.route;
  const wrote = () => carriedOut().length > 0 || amended.length > 0;
  /** What the conversation carries on from here. */
  const currentState = (offered: string[] = []): AgentState => {
    const ledgerState = ledger.snapshot();
    return {
      ledger: { ...ledgerState, facts: ledgerState.facts.slice(-120), userValues: ledgerState.userValues.slice(-60) },
      drafts: drafts.snapshot(),
      pendingClarification: pendingClarification.current,
      openClarifications: openClarifications.slice(-10),
      recordsSeen: records.seen,
      // The records moved in this turn: the next one loads fresh facts.
      cachedSnapshot: wrote() ? null : cachedSnapshot,
      offered: [...(input.state?.offered ?? []), ...offered].slice(-24),
      ...(removed.length ? { removed } : {}),
      ...(amountAsked.at !== null ? { amountAsked: amountAsked.at } : {}),
      ...(pinned ? { route: pinned } : {}),
    };
  };
  const keepProgress = async (): Promise<void> =>
    input.keep?.({ blocks: [...blocks], drafts: carriedOut().map((draft) => draft.id), amended: [...amended] }, currentState());

  const undoUntil = new Date(turnStartedAt + undoMs).toISOString();
  // What this message did before its answer was cut off is shown again; a write with no answer yet is settled from the
  // records first, and made now only when it is this same message asking.
  begun?.blocks.forEach(show);
  const settled = await settleUnanswered(ctx, begun !== null);
  for (const { draft, outcome } of settled) {
    const block = outcome.ok ? blockOf(drafts.card(draft), draft, undoUntil) : null;
    if (block) show(block);
  }

  // The facts behind the suggested questions: which one this message is, and what to suggest under the answer.
  const openingRead = loadStarterContext({ userId: input.user.id, userType: input.user.type }, now());
  const todayKey = businessDateKey(now());
  const currentGen = await getFinanceCacheGen(input.user.id, input.user.type).catch(() => null);
  const priorSnap = input.state?.cachedSnapshot ?? null;
  const reuseSnapshot =
    Boolean(priorSnap) &&
    currentGen !== null &&
    priorSnap!.gen === currentGen &&
    priorSnap!.day === todayKey &&
    ledger.all().length > 0;

  let userFactsText = priorSnap?.text ?? "";
  let firstName: string | null = priorSnap?.firstName ?? null;

  if (!reuseSnapshot) {
    if (records.seen !== null && currentGen !== null && currentGen !== records.seen) {
      ledger.markRecordsChanged();
    }
    const snapshot = await loadCallSnapshot(identity, ledger, now(), { refs: true, mode: "text" }).catch((error: unknown) => {
      log.warn({ err: error, event: "agent.snapshot_failed" }, "The user's facts could not be loaded");
      return null;
    });
    if (snapshot) {
      userFactsText = snapshot.text;
      firstName = snapshot.firstName ?? null;
      cachedSnapshot =
        currentGen !== null
          ? { gen: currentGen, day: todayKey, text: snapshot.text, firstName: snapshot.firstName ?? null }
          : null;
    }
    if (currentGen !== null) records.seen = currentGen;
  }
  const theirs = noteUserNumbers(ledger, input.message);
  drafts.beginUserRequest(false);
  drafts.heardUser(input.message);

  const system = agentInstructions(input.channel, input.persona, language);
  const context = agentContext({
    userFacts: userFactsText,
    summary: input.summary,
    firstName,
    today: todayKey,
  });
  const question: AgentTurnItem = { role: "user", text: input.message };
  const items: AgentTurnItem[] = [
    ...input.history.map((turn): AgentTurnItem =>
      turn.role === "user" ? { role: "user", text: turn.content } : { role: "model", text: turn.content, calls: [] },
    ),
    question,
  ];
  // Providers want the conversation to start with the user.
  while (items.length && items[0].role !== "user") items.shift();

  const tools = new Map(AGENT_TOOLS.map((tool) => [tool.declaration.name, tool]));
  const declarations = AGENT_TOOLS.map((tool) => tool.declaration);
  const usage: AgentTurnUsage = { steps: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, toolCostUsd: 0 };
  const toolsUsed: string[] = [];
  /** The same calls with what each one read («money_query:compare»), for the questions suggested after the answer. */
  const reads: string[] = [];
  let written = "";
  // «تمام، كده اتسجل هدف توفير شهري… أأكد؟»: a draft made in this turn and still waiting is never said to be done.
  const claimVeto = (sentence: string): string | null => {
    // «NB: `change_draft` is available…»: the model's own notes and tool names never reach the user.
    if (/`|(?:^|\s)NB:|\b(?:change_draft|record_draft|money_query|explore_entries|amend_receipt|app_help|draft_id|amount_ref|repeats_saved|app note)\b/i.test(sentence)) {
      return "الجملة دي فيها كلام داخلي أو اسم أداة: المستخدم مايشوفش ده، اكتبها بكلام عادي ليه";
    }
    // «ولंच بـ 120»: a word half in another script.
    if (/[\p{Script=Devanagari}\p{Script=Han}\p{Script=Cyrillic}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hebrew}\p{Script=Thai}]/u.test(sentence)) {
      return "الجملة دي فيها حروف من لغة تانية: اكتبها تاني بالعربي العادي";
    }
    // «شلت الخطة القديمة» in a turn that changed nothing (measured 2026-12-22).
    if (claimsActed(sentence) && !toolsUsed.some((name) => WRITING_TOOLS.has(name))) {
      return "الجملة دي بتقول إنك غيّرت أو مسحت حاجة، ومفيش حاجة اتغيرت في الرد ده: قول اللي حصل فعلاً، أو اعرض تعملها";
    }
    const waiting = drafts.latestPending();
    return waiting && waiting.createdAt >= turnStartedAt && (claimsDone(sentence) || claimsDoneInEnglish(sentence))
      ? "الجملة دي بتقول إن حاجة اتسجلت أو اتعملت وهي لسه مسودة مستنية موافقته: اقرأها في سطر واسأله يأكد"
      : null;
  };
  const guard = new NumberGuard(ledger, (text) => {
    // What a held sentence leaves behind («. .»), and an offer of nothing at the end of an answer, are not shown.
    if (text.trim() && !/[\p{L}\p{N}\p{Extended_Pictographic}]/u.test(text) && /[.!?؟\s]$/.test(written)) return;
    if (written.trim() && EMPTY_OFFER.test(text)) return;
    // A sentence the reader already has (a repaired answer starting over, a step repeating the last one) is not shown twice.
    const key = sentenceKey(text);
    if (key.length >= 12 && sentenceKey(written).includes(key)) return;
    // A held or repeated sentence leaves its line breaks behind: never more than one empty line in a row.
    if (!text.trim() && /\n\s*\n\s*$/.test(written)) return;
    // A step's words continue the last step's: never glued to its last sentence.
    const piece = written && !/\s$/.test(written) && !/^\s/.test(text) ? ` ${text}` : text;
    written += piece;
    input.sink({ type: "delta", text: piece });
  }, claimVeto, language, theirs);
  // One repair a turn: the first sentence the guard cannot back is handed back to the model instead of dropped.
  guard.allowRepair(true);
  let repaired = false;
  let retriedEmpty = false;
  const tier = tierOf(input.user.plan);

  const cacheKey = `ss-${input.user.type}-${input.user.id}-${input.channel}-${input.persona ?? "loji"}${language === "en" ? "-en" : ""}`;

  const recordFailedAgentAttempts = (failed: Array<{ provider: string; providerId: number | null; model: string; outcome: string; httpStatus: number; latencyMs: number }>) => {
    for (const attempt of failed) {
      void recordAiLedger({
        userId: input.user.id,
        userType: input.user.type,
        channel: input.channel,
        providerSlug: attempt.provider,
        providerId: attempt.providerId,
        modelId: attempt.model,
        promptTokens: 0,
        completionTokens: 0,
        latencyMs: attempt.latencyMs,
        httpStatus: attempt.httpStatus,
        finishReason: attempt.outcome,
        outcome: attempt.outcome,
        conversationId: input.conversationId,
      }).catch((error: unknown) => log.warn({ err: error, event: "agent.ledger_failed" }, "A failed agent attempt was not recorded"));
    }
  };

  const step = async (withTools: boolean): Promise<AgentStepAnswer> => {
    const answer = await agentModelStep({
      system,
      context,
      items,
      tools: withTools ? declarations : [],
      maxOutputTokens: input.maxOutputTokens,
      signal: input.signal,
      tier,
      cacheKey,
      pinned,
      onText: (delta) => guard.push(delta),
    }).catch(async (error: unknown) => {
      if (error instanceof AgentModelError && error.attempts?.length) {
        recordFailedAgentAttempts(error.attempts);
      }
      // The pinned route is gone (its model was removed), or it is busy on a turn's first step: the step may take any
      // route. A new turn carries only plain text from earlier turns, so it may move to another model; within a turn the
      // model's own parts (thought signatures) keep it on the route it started on. A 503 from the pinned Gemini model
      // used to fail the whole turn while the next model in the chain was free (2026-12-17).
      const busy = error instanceof AgentModelError && !error.streamed && ["overloaded", "quota", "network"].includes(error.code);
      if (pinned && error instanceof AgentModelError && (error.code === "no_route" || (busy && usage.steps === 0))) {
        pinned = undefined;
        try {
          return await agentModelStep({
            system,
            context,
            items,
            tools: withTools ? declarations : [],
            maxOutputTokens: input.maxOutputTokens,
            signal: input.signal,
            tier,
            cacheKey,
            onText: (delta) => guard.push(delta),
          });
        } catch (retryError) {
          if (retryError instanceof AgentModelError && retryError.attempts?.length) {
            recordFailedAgentAttempts(retryError.attempts);
          } else if (retryError instanceof AgentModelError && retryError.code === "no_route") {
            recordFailedAgentAttempts([{ provider: "none", providerId: null, model: "none", outcome: "no_route", httpStatus: 0, latencyMs: 0 }]);
          }
          throw retryError;
        }
      }
      if (error instanceof AgentModelError && !error.attempts?.length && error.code === "no_route") {
        recordFailedAgentAttempts([{ provider: "none", providerId: null, model: "none", outcome: "no_route", httpStatus: 0, latencyMs: 0 }]);
      }
      throw error;
    });
    if (answer.failedAttempts?.length) recordFailedAgentAttempts(answer.failedAttempts);
    pinned = { provider: answer.provider, model: answer.model };
    usage.steps += 1;
    usage.promptTokens += answer.promptTokens;
    usage.cachedTokens += answer.cachedTokens;
    usage.outputTokens += answer.outputTokens;
    usage.costUsd += answer.costUsd;
    usage.provider = answer.provider;
    usage.model = answer.model;
    void recordAiLedger({
      userId: input.user.id,
      userType: input.user.type,
      channel: input.channel,
      providerSlug: answer.provider,
      providerId: answer.providerId,
      modelId: answer.model,
      promptTokens: answer.promptTokens,
      completionTokens: answer.outputTokens,
      cachedTokens: answer.cachedTokens,
      cacheWriteTokens: answer.cacheWriteTokens,
      ...(answer.priced === false ? { priced: false } : { costUsd: answer.costUsd }),
      latencyMs: answer.latencyMs,
      finishReason: answer.finishReason,
      outcome: "ok",
      conversationId: input.conversationId,
    }).catch((error: unknown) => log.warn({ err: error, event: "agent.ledger_failed" }, "An agent step was not recorded"));
    return answer;
  };

  const noteUse = (call: { name: string; args: Record<string, unknown> }) => {
    toolsUsed.push(call.name);
    const what = call.args.metric ?? call.args.group_by ?? call.args.measure;
    reads.push(typeof what === "string" ? `${call.name}:${what}` : call.name);
  };
  const isReadOnlyCall = (call: { name: string; args: Record<string, unknown> }) =>
    call.name === "money_query" ||
    call.name === "explore_entries" ||
    call.name === "app_help" ||
    call.name === "market" ||
    call.name === "analyze" ||
    (call.name === "memory" && (call.args.op === "search" || call.args.op === "list" || call.args.op === undefined));

  const runOne = async (call: { id: string; name: string; args: Record<string, unknown> }) => {
    const tool = tools.get(call.name);
    if (!tool) {
      return {
        result: { id: call.id, name: call.name, response: { ok: false, error: "unknown_tool" } as Record<string, unknown> },
        block: null as AgentBlock | null,
      };
    }
    try {
      const outcome: ExploreOutcome = await tool.run(call.args, ctx);
      if (outcome.costUsd) usage.toolCostUsd += outcome.costUsd;
      const draftId = outcome.card?.kind === "draft" ? outcome.card.draftId : undefined;
      const block = outcome.block ?? blockOf(outcome.card, draftId ? drafts.get(draftId) : undefined, undoUntil);
      return {
        result: { id: call.id, name: call.name, response: toolResponse(language === "en" && call.name === "app_help" ? guideInEnglish(outcome.response) : outcome.response) },
        block,
      };
    } catch (error) {
      if (input.signal.aborted) throw error;
      log.warn({ err: error, event: "agent.tool_failed", tool: call.name }, "An agent tool failed");
      return {
        result: {
          id: call.id,
          name: call.name,
          response: { ok: false, error: "tool_failed", say: "الجزء ده مش متاح دلوقتي. قول كده بوضوح." } as Record<string, unknown>,
        },
        block: null as AgentBlock | null,
      };
    }
  };

  // A suggested question is answered by code from the person's own figures: at once, in checked words, with no model.
  const opening = await openingRead;
  // The same message, sent again after its answer was cut off: what it did is told, and nothing is done again.
  let interrupted = begun !== null && (wrote() || drafts.unanswered().length > 0);
  const starter = interrupted ? null : matchStarter(input.message, opening);
  const prepared = starter
    ? await prepareStarter(starter, opening, language, ctx, async (name, args) => {
        const { result, block } = await runOne({ id: `starter_${name}`, name, args });
        return { response: result.response, block };
      })
    : null;
  if (prepared) {
    written = prepared.text;
    input.sink({ type: "delta", text: written });
    prepared.blocks.forEach(show);
  }
  const told = await alertsTold(input.user, opening.picture);
  const note = toldNote(told, opening.picture);
  // At the end of the request, after the person's words: the instructions and the facts before it stay cached.
  if (note) question.text = `${input.message}\n\n(APP NOTE, not from the person and never mentioned to them: ${note})`;

  /** The model's steps, until it has answered. */
  const work = async (): Promise<void> => {
    let final = false;
    for (let index = 0; index < input.maxSteps && !final; index += 1) {
      input.signal.throwIfAborted();
      const writtenBefore = written.length;
      const answer = await step(true);
      // A reply cut at its output limit leaves its unfinished sentence out; a whole reply ends as it is.
      const truncated = TRUNCATED.test(answer.finishReason ?? "");
      if (truncated) guard.dropPartial();
      else guard.flush();
      const held = guard.takeHeld();
      if (!answer.calls.length) {
        if (held && !repaired) {
          repaired = true;
          guard.allowRepair(false);
          items.push({ role: "model", text: answer.text, calls: [], raw: answer.raw });
          items.push({ role: "user", text: repairNote(held, written) + IN_ENGLISH_STILL[language] });
          index -= 1;
          continue;
        }
        // An empty reply (only thinking, or cut before its first sentence) is asked again once; a reply the guard held
        // back is not empty and is not asked again.
        if (written.length === writtenBefore && !written.trim() && (!answer.text.trim() || truncated) && !retriedEmpty) {
          retriedEmpty = true;
          index -= 1;
          continue;
        }
        final = true;
        break;
      }
      items.push({ role: "model", text: answer.text, calls: answer.calls, raw: answer.raw });
      const results: Array<{ id: string; name: string; response: Record<string, unknown> }> = [];
      if (answer.calls.length > 1 && answer.calls.every(isReadOnlyCall)) {
        for (const call of answer.calls) {
          input.sink({ type: "status", status: STATUS_BY_TOOL[call.name] ?? "thinking" });
          noteUse(call);
        }
        const settled = await Promise.all(answer.calls.map(runOne));
        for (const entry of settled) {
          if (entry.block) show(entry.block);
          results.push(entry.result);
        }
      } else {
        for (const call of answer.calls) {
          input.sink({ type: "status", status: STATUS_BY_TOOL[call.name] ?? "thinking" });
          noteUse(call);
          const entry = await runOne(call);
          if (entry.block) show(entry.block);
          results.push(entry.result);
          if (WRITING_TOOLS.has(call.name) && wrote()) {
            await keepProgress().catch((error: unknown) => log.warn({ err: error, event: "agent.keep_failed" }, "A turn's progress was not kept"));
          }
        }
      }
      items.push({ role: "tool", results });
      // A turn that only recorded what the user said is done: the receipt says it, and a model step to say "اتسجل"
      // again would cost time and money for words the reader already settled.
      const receipts = blocks.filter(isSaved);
      if (
        answer.calls.every((call) => call.name === "record_draft") &&
        results.every((result) => result.response.saved === true) &&
        receipts.length > 0
      ) {
        const said = receiptSentence(receipts, language);
        guard.push(said);
        guard.flush();
        final = true;
        break;
      }
    }
    // Out of steps with tools still asked for: one last step answers from what was read.
    if (!final) {
      items.push({ role: "user", text: "(ملاحظة من التطبيق: جاوب دلوقتي من اللي قريته، من غير أدوات تانية.)" + IN_ENGLISH_STILL[language] });
      const last = await step(false);
      if (TRUNCATED.test(last.finishReason ?? "")) guard.dropPartial();
      else guard.flush();
      guard.takeHeld();
    }
  };
  if (!prepared && !interrupted && input.modelRefused) {
    written = translateText(input.modelRefused, language);
    input.sink({ type: "delta", text: written });
  } else if (!prepared && !interrupted) {
    try {
      await work();
    } catch (error) {
      // With nothing done there is nothing to keep: the message can simply be sent again.
      if (!wrote() && !drafts.unanswered().length) throw error;
      log.warn({ err: error, event: "agent.turn_interrupted" }, "An agent turn stopped after it had written");
      guard.dropPartial();
      interrupted = true;
    }
  }
  if (interrupted) {
    const told = interruptedText(blocks, wrote(), drafts.unanswered().length > 0, language);
    const piece = written.trim() ? `\n${told}` : told;
    written += piece;
    input.sink({ type: "delta", text: piece });
  }

  const usedFallback = !written.trim();
  if (!written.trim()) {
    const fallback = guard.stats.blockedSentences
      ? translateText("مش هقولك رقم مش متأكد منه. قولي تقصد أنهي فترة أو بند بالظبط وأنا أجيبهولك من حساباتك.", language)
      : translateText("مقدرتش أوصل لإجابة دلوقتي. جرّب تاني كمان شوية.", language);
    written = fallback;
    input.sink({ type: "delta", text: fallback });
  }
  // The answer is the read-back of a draft made in it: a typed yes after it counts.
  drafts.heardAssistant(written);
  if (starter) void markStarterUsed(opening.user, starter.id);
  void noteAlertsTold(input.user, opening.picture, told, written);

  const executed = carriedOut();
  const recordedExpenseIds = executed.filter((draft) => draft.kind === "expenses").flatMap((draft) => draft.resultIds ?? []);
  const ledgerChanged = executed.length > 0 || amended.length > 0;

  const replies = nextQuestions({
    ctx: opening,
    lang: language,
    starterId: starter?.id,
    asked: [...input.history.filter((turn) => turn.role === "user").map((turn) => turn.content), input.message],
    text: written,
    blocks,
    toolsUsed: reads,
    offered: input.state?.offered ?? [],
    failed: usedFallback || interrupted,
  });
  if (replies.length) show({ kind: "quick_replies", replies });

  return {
    text: written.trim(),
    blocks,
    state: currentState(replies),
    usage,
    guard: guard.stats,
    toolsUsed,
    recordedExpenseIds,
    ledgerChanged,
    amended,
    forgotten: ctx.forgotten ?? [],
    quality: { repaired, retriedEmpty, fallback: usedFallback, ...(interrupted ? { interrupted } : {}), ...(starter ? { starter: starter.id } : {}) },
  };
}
