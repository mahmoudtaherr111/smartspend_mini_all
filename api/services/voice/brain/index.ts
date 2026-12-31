/**
 * One call's brain: its instructions, its tools, the facts it may say, its drafts and the checks on what the
 * assistant actually said. A new brain is built for every call; its state travels with the call if the call moves
 * to another server.
 */
import { randomBytes } from "crypto";
import { getProfileSnapshot } from "../../finance-semantic-layer";
import type { VoiceWaitDetail } from "../../../../contracts/voice-protocol";
import type {
  CallBrain,
  CallIdentity,
  SpeechCheck,
} from "../gateway/call-session";
import { distressCard, distressIn, distressNote, HELP_LINES } from "./distress";
import {
  claimsDone,
  DONE_CLAIM_NOTE,
  DoneClaimCheck,
  FAILURE_CLAIM_NOTE,
  FailureClaimCheck,
  WrittenAmountCheck,
} from "./claims";
import { DraftBook } from "./drafts";
import { FactLedger } from "./facts";
import { buildInstruction, openingNote, REPLY_NUDGE, TURN_NUDGE } from "./instructions";
import { markAsked } from "./profile-questions";
import { loadCallSnapshot } from "./snapshot";
import { analyzeTool } from "./tools/analyze";
import { appHelpTool } from "./tools/app-help";
import { calculateTool } from "./tools/calculate";
import { marketTool } from "./tools/market";
import { memoryTool, memoryToolNoAnswer } from "./tools/memory";
import { moneyQueryCoach } from "./tools/money-query";
import {
  cancelTool,
  changeDraftCoachTool,
  confirmTool,
  dropRuntimeAction,
  executeDraft,
  RECORDS_CHANGED_SAY,
  recordDraftTool,
  settleDraft,
  settleUnanswered,
} from "./tools/record";
import type { PendingVoiceClarification, ToolContext, VoiceAppCalls, VoiceTool } from "./tools/types";
import {
  correctionNote,
  extractSpokenNumbers,
  SpokenNumberValidator,
  type Mismatch,
} from "./validator";
import { spellAmount } from "./spoken";
import { voiceGender } from "./voices";
import { personaForVoiceGender, type PersonaId } from "../../personas";

/** The call's assistant: the ticket's, else (a call stored before decision 0085) the one of its voice's gender. */
function callPersona(options: { persona?: PersonaId; voiceName: string }): PersonaId {
  return options.persona ?? personaForVoiceGender(voiceGender(options.voiceName));
}

export type { VoiceAppCalls } from "./tools/types";

/**
 * The advisor's tools (v3, every user): reads of every money domain, the calculator, drafts behind the consent gate,
 * memory, the app guide, market prices, and `analyze` for anything that needs real thinking.
 */
export const VOICE_TOOLS: VoiceTool[] = [
  moneyQueryCoach,
  calculateTool,
  analyzeTool,
  recordDraftTool,
  changeDraftCoachTool,
  confirmTool,
  cancelTool,
  memoryTool,
  appHelpTool,
  marketTool,
];

export interface BrainOptions {
  app: VoiceAppCalls;
  now?: () => Date;
  tools?: VoiceTool[];
}

export function createCallBrain(options: BrainOptions): CallBrain {
  const now = options.now ?? (() => new Date());
  const ledger = new FactLedger();
  const drafts = new DraftBook(() => now().getTime());
  const validator = new SpokenNumberValidator(ledger);
  const claims = new DoneClaimCheck();
  const failures = new FailureClaimCheck();
  const writtenAmounts = new WrittenAmountCheck();
  const openClarifications: number[] = [];
  const pendingClarification: { current: PendingVoiceClarification | null } = { current: null };
  const toolMap = (list: VoiceTool[]) =>
    new Map(list.map((tool) => [tool.declaration.name, tool]));
  const tools = toolMap(options.tools ?? VOICE_TOOLS);
  const analysis = { maxLevel: "medium" as "off" | "low" | "medium" | "high", perCall: 3, used: 0 };
  let persona: PersonaId = "loji";
  const records: { seen: number | null } = { seen: null };
  let searches = 0;
  const forgotten: string[] = [];
  /** The call's own mark on the app's notes, unknown to the user (never sent to the app, never spoken). */
  let noteTag = `#${randomBytes(3).toString("hex")}`;
  let explicitRequestBoundary = false;
  let heardWords = "";
  let helpedAt = -Infinity;
  let receiptPending = false;
  let receiptDraftId: string | null = null;
  /**
   * A draft tool ran for the user's latest request. When it made no draft (it asked about an amount, or refused),
   * nothing waits and nothing was written, yet a model sure of the outcome said «اتسجلت خلاص» in an evaluation: so
   * until the next request the call's speech is checked as it is around a draft, and a completion claim is stopped.
   */
  let draftingThisRequest = false;
  const completionBlocked = () => {
    const waiting = drafts.latestPending();
    if (waiting) return waiting.kind !== "undo";
    if (receiptPending) return drafts.get(receiptDraftId ?? "")?.status !== "executed";
    return draftingThisRequest;
  };
  const completionNote = () => drafts.latestPending() ? DONE_CLAIM_NOTE
    : receiptPending
      ? "(ملاحظة من التطبيق: التنفيذ لسه ما اتأكدش إنه اكتمل. متقولش إنه اتحفظ. وضح إنك بتتأكد من النتيجة أو إن المحاولة ما اكتملتش، حسب رد الأداة.)"
      : "(ملاحظة من التطبيق: مفيش حاجة اتسجلت ولا فيه مسودة: الأداة رجعت سؤال أو رفض. متقولش إن حاجة اتسجلت؛ اسأل اللي الأداة طلبته.)";
  const incompletePreviews = new Set<string>();
  let cachedSalaryDay: { at: number; value: number | undefined } | null = null;

  const context = (
    identity: CallIdentity,
    signal: AbortSignal,
    beforeWrite?: (draftId: string) => Promise<boolean>,
  ): ToolContext => ({
    identity,
    ledger,
    drafts,
    app: options.app,
    signal,
    now,
    openClarifications,
    pendingClarification,
    records,
    coach: true,
    forgotten,
    beforeWrite,
    analysis,
    salaryDay: async () => {
      const ts = now().getTime();
      if (cachedSalaryDay && ts - cachedSalaryDay.at < 60_000) return cachedSalaryDay.value;
      const value = await getProfileSnapshot({
        userId: identity.userId,
        userType: identity.userType,
      })
        .then((profile) => profile.salaryDay)
        .catch(() => undefined);
      cachedSalaryDay = { at: ts, value };
      return value;
    },
  });

  const check = (mismatch: Mismatch | null): SpeechCheck | null => {
    if (!mismatch) return null;
    if (mismatch.stale)
      return {
        kind: "stale_number",
        note: null,
        incident: { spoken: mismatch.spoken },
      };
    return {
      note: validator.shouldCorrect(mismatch) ? correctionNote(mismatch) : null,
      // Numbers only: which figure was said and which it should have been, never the sentence.
      incident: {
        spoken: mismatch.spoken,
        intended: mismatch.intended?.value ?? null,
      },
    };
  };

  return {
    async prepare(identity, callOptions) {
      persona = callPersona(callOptions);
      if (callOptions.analysis) {
        analysis.maxLevel = callOptions.analysis.maxLevel;
        analysis.perCall = callOptions.analysis.perCall;
      }
      const snapshot = await loadCallSnapshot(identity, ledger, now(), { refs: true });
      if (snapshot.question)
        await markAsked(identity.userId, identity.userType, now()).catch(
          () => undefined,
        );
      // When the user has no pending profile question, omit memory's `answer` op & its 3 params for the whole call
      // (~90 schema tokens saved on every single turn).
      const callTools = [...tools.values()].map((tool) =>
        !snapshot.question && tool === memoryTool ? memoryToolNoAnswer.declaration : tool.declaration,
      );
      return {
        instruction: buildInstruction({ snapshot, persona: callPersona(callOptions), laughter: callOptions.laughter, noteTag }),
        tools: callTools,
      };
    },

    async refreshInstruction(identity, callOptions, refreshOptions) {
      const snapshot = await loadCallSnapshot(identity, ledger, now(), {
        refs: true,
        ...(refreshOptions?.preserveLatestBatch ? { preserveBatch: true } : {}),
      });
      return buildInstruction({ snapshot, persona: callPersona(callOptions), laughter: callOptions.laughter, noteTag });
    },

    openingNote: (resumed, recent) => openingNote(resumed, recent, persona),

    replyNudge: (after) => (after === "turn" ? TURN_NUDGE : REPLY_NUDGE),

    appNote(text) {
      const inner = text
        .replace(/^\(ملاحظة من التطبيق[^:]*:\s*/, "")
        .replace(/\)\s*$/, "");
      return `(ملاحظة من التطبيق ${noteTag}: ${inner})`;
    },

    waitDetail(calls) {
      const call = calls[0];
      if (!call) return undefined;
      if (call.name === "money_query")
        return call.args?.metric === "report" ? "report" : "records";
      const byTool: Record<string, VoiceWaitDetail> = {
        memory: "memory",
        calculate: "thinking",
        analyze: "analysis",
        market_price: "market",
        market: "market",
        app_help: "guide",
        record_draft: "saving",
        change_draft: "saving",
        confirm: "saving",
        cancel: "saving",
      };
      return byTool[call.name];
    },

    writes: (name) => name === "confirm",

    async runTool(call, runContext) {
      const tool = tools.get(call.name);
      if (!tool) {
        failures.toolAnswered(false);
        return { response: { ok: false, error: "unknown_tool" } };
      }
      // A tool the call stopped (its time ran out) failed as far as the user's request goes.
      runContext.signal.addEventListener(
        "abort",
        () => failures.toolAnswered(false),
        { once: true },
      );
      try {
        if (call.name === "market") searches += 1;
        if (call.name === "record_draft" || call.name === "change_draft") draftingThisRequest = true;
        if (call.name === "confirm") {
          receiptPending = true;
          receiptDraftId = typeof call.args.draft_id === "string" ? call.args.draft_id : drafts.latestPending()?.id ?? null;
        }
        const outcome = await tool.run(
          call.args,
          context(
            runContext.identity,
            runContext.signal,
            runContext.beforeWrite,
          ),
        );
        if (call.name === "confirm" && outcome.response.ok === true && outcome.card?.kind === "draft" && outcome.card.status === "executed") receiptPending = true;
        if (!runContext.signal.aborted)
          failures.toolAnswered(
            outcome.response.ok !== false ||
              !/^tool_|unavailable|failed|unknown_outcome/.test(
                String(outcome.response.error ?? ""),
              ),
          );
        return outcome;
      } catch (error) {
        failures.toolAnswered(false);
        throw error;
      }
    },

    onUserRequest(_epoch, audio) {
      heardWords = "";
      receiptPending = false;
      receiptDraftId = null;
      draftingThisRequest = false;
      explicitRequestBoundary = true;
      failures.newRequest();
      claims.newRequest();
      drafts.beginUserRequest(audio);
    },

    onUserSpeechEnded() {
      drafts.endUserSpeech();
    },

    onUserWords(text) {
      if (!explicitRequestBoundary) {
        failures.newRequest();
        claims.newRequest();
      }
      drafts.heardUser(text);
      validator.noteUserWords(text);
      // A transcript arrives in pieces, so the sentence is read as far as it has come.
      heardWords = `${heardWords}${text}`.slice(-400);
      const distress = distressIn(heardWords) ?? distressIn(text);
      if (!distress || now().getTime() - helpedAt < 30_000) return null;
      helpedAt = now().getTime();
      heardWords = "";
      for (const line of HELP_LINES) ledger.noteUserValue(line);
      return { note: distressNote(distress), card: distressCard(distress) };
    },

    onAssistantWords(text, presented = true) {
      // The assistant speaking after a draft was made is it being read out: a spoken yes counts from here.
      // Saying a waiting draft is done is the worse mistake, so it is corrected first.
      // An undo draft talks about what was recorded before, so only new records and actions are checked.
      const claimed = claims.add(
        text,
        completionBlocked(),
      );
      const failure = failures.add(text);
      const misstated = writtenAmounts.add(
        text,
        drafts.justWritten(Infinity),
        (words) =>
          extractSpokenNumbers(words)
            .filter((number) => number.money || number.value >= 10)
            .map((number) => number.value),
      );
      const numbers = check(validator.addAssistantWords(text));
      if (claimed)
        return {
          kind: "done_claim_before_confirm",
          note: claimed === "note" ? completionNote() : null,
          incident: { waitingDraft: true, corrected: claimed === "note" },
        };
      if (misstated) {
        return {
          kind: "wrong_amount_after_write",
          note: misstated.correct
            ? `(ملاحظة من التطبيق: اللي اتسجل ${spellAmount(misstated.written, { exact: true }).text} مش ${spellAmount(misstated.spoken, { exact: true }).text}. صحح بجملة قصيرة.)`
            : null,
          incident: { spoken: misstated.spoken, written: misstated.written },
        };
      }
      if (failure) {
        return {
          kind: "failure_claim_without_tool",
          note: failure.retry ? FAILURE_CLAIM_NOTE : null,
          incident: {
            toolsCalled: failure.toolsCalled,
            retried: failure.retry,
          },
        };
      }
      if (!numbers && presented) drafts.heardAssistant(text);
      return numbers;
    },

    onAssistantPresented: (text) => drafts.heardAssistant(text),

    claimsUnconfirmedDone: (text) => completionBlocked() && claimsDone(text),
    unconfirmedDoneNote: completionNote,

    onTurnEnd() {
      claims.endTurn();
      failures.endTurn();
      writtenAmounts.endTurn();
      const numbers = check(validator.endTurn());
      const waiting = drafts.latestPending();
      if (
        waiting &&
        waiting.presentedAt === undefined &&
        drafts.spokeAfter(waiting) &&
        !incompletePreviews.has(waiting.id)
      ) {
        incompletePreviews.add(waiting.id);
        const readback = waiting.lines
          .map(
            (line) =>
              `${line.amount === undefined ? "" : `${spellAmount(line.amount, { exact: true }).text} جنيه `}${line.label}`,
          )
          .join("، ");
        return {
          kind: "draft_preview_incomplete",
          note: `(ملاحظة من التطبيق: المسودة لسه ما اتعرضتش كاملة. قول «${waiting.title}: ${readback}. أأكد؟» واستنى موافقته من جديد.)`,
          incident: { previewIncomplete: true },
        };
      }
      return numbers;
    },

    async settleWrites(identity, beforeWrite) {
      if (!drafts.unanswered().length) return { settled: [], left: 0 };
      const settled = await settleUnanswered(
        context(identity, new AbortController().signal, beforeWrite ?? undefined),
        beforeWrite !== null,
      );
      return {
        settled: settled
          .filter(({ outcome }) => !outcome.unsure)
          .map(({ draft, outcome }) => ({
            card: drafts.card(draft),
            note: outcome.ok
              ? `(ملاحظة من التطبيق: العملية اللي كنا بنتأكد منها اتعملت: ${outcome.message}. قول ده في جملة قصيرة، ومتسجلهاش تاني. ${RECORDS_CHANGED_SAY})`
              : "(ملاحظة من التطبيق: العملية اللي كنا بنتأكد منها ماتمتش، والسجل بيقول إنها مش موجودة. قول كده بوضوح واعرض تحاول تاني.)",
          })),
        left: drafts.unanswered().length,
      };
    },

    async onCardAction(action, draftId, identity, beforeWrite) {
      const draft = drafts.get(draftId);
      if (!draft) return null;
      if (action === "cancel") {
        if (draft.status !== "pending") return null;
        drafts.settle(draftId, "cancelled");
        await dropRuntimeAction(draft, { identity });
        return {
          card: drafts.card(draft),
          note: "(ملاحظة من التطبيق: المستخدم لغى المسودة من الشاشة. قول إنها اتلغت في كلمتين.)",
        };
      }
      receiptPending = true;
      receiptDraftId = draftId;
      const tapped = context(identity, new AbortController().signal, beforeWrite);
      // Agreed to before, with no answer yet: the same draft is finished, it is not an old one.
      const gate = draft.status === "executing" ? null : drafts.gate(draftId, true);
      if (gate && !gate.ok) {
        return {
          card: drafts.card(drafts.get(draftId) ?? draft),
          note: "(ملاحظة من التطبيق: المستخدم ضغط تأكيد على مسودة قديمة أو خلصت صلاحيتها، فماتنفذتش. قوله كده في جملة واعرض تجهزها تاني.)",
        };
      }
      const result = gate ? await executeDraft(gate.draft, tapped) : await settleDraft(draft, tapped, true);
      return {
        card: drafts.card(drafts.get(draftId)!),
        note: result.ok
          ? `(ملاحظة من التطبيق: المستخدم أكد من الشاشة واتعمل: ${result.message}. قول ده في جملة قصيرة. ${RECORDS_CHANGED_SAY})`
          : result.unsure
            ? "(ملاحظة من التطبيق: المستخدم أكد من الشاشة ولسه مش معروف العملية اتعملت ولا لأ. قول إنك بتتأكد، ومتقولش إنها اتعملت ولا إنها فشلت، ومتسجلهاش من جديد.)"
            : result.unknown
              ? "(ملاحظة من التطبيق: المستخدم أكد من الشاشة ومش مؤكد إن العملية اتحفظت. قول للمستخدم يبص على سجله قبل ما يعيدها.)"
              : "(ملاحظة من التطبيق: المستخدم أكد من الشاشة بس العملية ماتمتش. قول كده بوضوح واعرض تحاول تاني.)",
      };
    },

    awaitingConfirmation: () => drafts.awaiting(),
    verifySpeechBeforePlayback: () => drafts.awaiting() || receiptPending || draftingThisRequest,
    draftCards: () => drafts.recentCards(),
    draftCard: (draftId) => {
      const draft = drafts.get(draftId);
      return draft ? drafts.card(draft) : null;
    },

    summary: () => drafts.summary(),

    usageCounts: () => ({ analyses: analysis.used, searches }),

    forgotten: () => [...forgotten],

    snapshot: () => ({
      ledger: ledger.snapshot(),
      drafts: drafts.snapshot(),
      openClarifications: [...openClarifications],
      pendingClarification: pendingClarification.current,
      noteTag,
      recordsSeen: records.seen,
      failureRetries: failures.snapshot(),
      doneNotes: claims.snapshot(),
      receiptPending,
      receiptDraftId,
      draftingThisRequest,
      forgotten: [...forgotten],
      analysis: { ...analysis },
      searches,
    }),

    restore(state) {
      const saved = (state ?? {}) as {
        ledger?: Parameters<FactLedger["restore"]>[0];
        drafts?: Parameters<DraftBook["restore"]>[0];
        openClarifications?: number[];
        pendingClarification?: PendingVoiceClarification | null;
        noteTag?: string;
        recordsSeen?: number | null;
        failureRetries?: { retries?: number };
        doneNotes?: { notes?: number };
        receiptPending?: boolean;
        receiptDraftId?: string | null;
        draftingThisRequest?: boolean;
        forgotten?: string[];
        analysis?: typeof analysis;
        searches?: number;
      };
      ledger.restore(saved.ledger);
      drafts.restore(saved.drafts);
      openClarifications.splice(
        0,
        openClarifications.length,
        ...(saved.openClarifications ?? []),
      );
      pendingClarification.current = saved.pendingClarification ?? null;
      if (saved.noteTag) noteTag = saved.noteTag;
      records.seen = saved.recordsSeen ?? null;
      failures.restore(saved.failureRetries);
      claims.restore(saved.doneNotes);
      receiptPending = saved.receiptPending === true;
      receiptDraftId = saved.receiptDraftId ?? null;
      draftingThisRequest = saved.draftingThisRequest === true;
      forgotten.splice(0, forgotten.length, ...(saved.forgotten ?? []));
      if (saved.analysis) Object.assign(analysis, saved.analysis);
      searches = saved.searches ?? 0;
    },
  };
}
