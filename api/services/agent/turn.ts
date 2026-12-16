/**
 * One assistant turn in a text channel: the model reads, calculates and writes through the call's tools until it can
 * answer, at most `maxSteps` steps; its words stream through the number guard; what the tools return becomes cards.
 *
 * The turn keeps the call's guarantees: every figure comes from a tool or the user's facts (the guard holds the rest
 * back), a write waits for the user's yes except a recording the reader found clear (the owner's auto-save for text
 * channels), and a draft confirmed by a tap or a typed yes passes the same gate as the call's spoken one.
 */
import type { AgentBlock } from "../../../contracts/agent-blocks";
import type { VoiceCard } from "../../../contracts/voice-protocol";
import { recordAiLedger } from "../../lib/ai-ledger";
import { businessDateKey } from "../../lib/app-time";
import { createLogger } from "../../lib/log";
import { getProfileSnapshot } from "../finance-semantic-layer";
import { DraftBook, type Draft } from "../voice/brain/drafts";
import { FactLedger } from "../voice/brain/facts";
import { VOICE_TOOLS } from "../voice/brain/index";
import { loadCallSnapshot } from "../voice/brain/snapshot";
import { appHelpTopicTool } from "../voice/brain/tools/app-help";
import type { PendingVoiceClarification, ToolContext, VoiceTool } from "../voice/brain/tools/types";
import type { CallIdentity } from "../voice/gateway/call-session";
import { agentApp } from "./app";
import { formatAmount, NumberGuard, noteUserNumbers, type GuardStats } from "./guard";
import { agentContext, agentInstructions } from "./instructions";
import { AgentModelError, agentModelStep } from "./model";
import type { AgentChannel, AgentEventSink, AgentStepAnswer, AgentTurnItem } from "./types";

const log = createLogger("agent");

/** What a conversation carries from one turn to the next, kept in its metadata. */
export interface AgentState {
  ledger?: ReturnType<FactLedger["snapshot"]>;
  drafts?: ReturnType<DraftBook["snapshot"]>;
  pendingClarification?: PendingVoiceClarification | null;
  recordsSeen?: number | null;
  /** The route the conversation's last answer came from. */
  route?: { provider: string; model: string };
}

export interface AgentTurnInput {
  user: { id: number; type: "oauth" | "local"; plan: string; role: string };
  channel: AgentChannel;
  conversationId: number;
  message: string;
  /** The latest turns of the conversation, oldest first, without the new message. */
  history: Array<{ role: "user" | "assistant"; content: string }>;
  summary?: string | null;
  state?: AgentState | null;
  signal: AbortSignal;
  sink: AgentEventSink;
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
}

/** The tools of the text channels: the call's, with the guide picked by topic. */
export const AGENT_TOOLS: VoiceTool[] = VOICE_TOOLS.map((tool) => (tool.declaration.name === "app_help" ? appHelpTopicTool : tool));

const STATUS_BY_TOOL: Record<string, "looking_up" | "analyzing" | "saving" | "guide" | "market" | "memory" | "thinking"> = {
  money_query: "looking_up",
  calculate: "thinking",
  analyze: "analyzing",
  record_draft: "saving",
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

/** The card a tool answer shows, as an agent block (the call's cards are the same shape). */
function blockOf(card: VoiceCard | undefined, draft: Draft | undefined, undoUntil: string): AgentBlock | null {
  if (!card) return null;
  if (card.kind === "draft" && draft && draft.kind === "expenses" && draft.status === "executed" && draft.resultIds?.length) {
    return {
      kind: "receipt",
      title: draft.title.replace(/^تسجيل /, "اتسجل: ").replace(/^اتسجل: مصروف$/, "اتسجل"),
      items: draft.lines
        .filter((line) => line.amount !== undefined)
        .map((line) => ({ label: line.label, amount: line.amount!, ...(line.detail ? { category: line.detail } : {}) })),
      expenseIds: draft.resultIds,
      undoUntil,
    };
  }
  return card;
}

/** "اتسجل: 120 جنيه مواصلات، و45 جنيه قهوة." from the receipts of this turn, with figures from the facts. */
function receiptSentence(receipts: AgentBlock[]): string {
  const items = receipts.flatMap((block) => (block.kind === "receipt" ? block.items : []));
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
  const identity = callIdentity(input);
  const ledger = new FactLedger();
  // A typed answer can come minutes later; the action runtime keeps its drafts for 30 minutes too.
  const drafts = new DraftBook(() => now().getTime(), 30 * 60_000);
  ledger.restore(input.state?.ledger);
  drafts.restore(input.state?.drafts);
  const pendingClarification = { current: input.state?.pendingClarification ?? null };
  const records = { seen: input.state?.recordsSeen ?? null };
  const analysis = { ...input.analysis, used: 0 };
  const ctx: ToolContext = {
    identity,
    channel: input.channel,
    ledger,
    drafts,
    app: agentApp(),
    signal: input.signal,
    now,
    openClarifications: [],
    pendingClarification,
    records,
    coach: true,
    forgotten: [],
    analysis,
    salaryDay: () =>
      getProfileSnapshot({ userId: input.user.id, userType: input.user.type })
        .then((profile) => profile.salaryDay)
        .catch(() => undefined),
  };

  const snapshot = await loadCallSnapshot(identity, ledger, now(), { refs: true }).catch((error: unknown) => {
    log.warn({ err: error, event: "agent.snapshot_failed" }, "The user's facts could not be loaded");
    return null;
  });
  noteUserNumbers(ledger, input.message);
  drafts.beginUserRequest(false);
  drafts.heardUser(input.message);

  const system = agentInstructions(input.channel);
  const context = agentContext({
    userFacts: snapshot?.text ?? "",
    summary: input.summary,
    firstName: snapshot?.firstName ?? null,
    today: businessDateKey(now()),
  });
  const items: AgentTurnItem[] = [
    ...input.history.map((turn): AgentTurnItem =>
      turn.role === "user" ? { role: "user", text: turn.content } : { role: "model", text: turn.content, calls: [] },
    ),
    { role: "user", text: input.message },
  ];
  // Providers want the conversation to start with the user.
  while (items.length && items[0].role !== "user") items.shift();

  const tools = new Map(AGENT_TOOLS.map((tool) => [tool.declaration.name, tool]));
  const declarations = AGENT_TOOLS.map((tool) => tool.declaration);
  const usage: AgentTurnUsage = { steps: 0, promptTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, toolCostUsd: 0 };
  const toolsUsed: string[] = [];
  const blocks: AgentBlock[] = [];
  let written = "";
  const guard = new NumberGuard(ledger, (text) => {
    written += text;
    input.sink({ type: "delta", text });
  });
  const undoUntil = new Date(now().getTime() + Math.max(1, input.undoMinutes ?? 10) * 60_000).toISOString();
  let pinned = input.state?.route;
  const tier = tierOf(input.user.plan);

  const step = async (withTools: boolean): Promise<AgentStepAnswer> => {
    const answer = await agentModelStep({
      system,
      context,
      items,
      tools: withTools ? declarations : [],
      maxOutputTokens: input.maxOutputTokens,
      signal: input.signal,
      tier,
      cacheKey: `ss-${input.user.type}-${input.user.id}-${input.channel}`,
      pinned,
      onText: (delta) => guard.push(delta),
    }).catch(async (error: unknown) => {
      // The pinned route is gone (its model was removed): the next step may take any route.
      if (pinned && error instanceof AgentModelError && error.code === "no_route") {
        pinned = undefined;
        return agentModelStep({
          system,
          context,
          items,
          tools: withTools ? declarations : [],
          maxOutputTokens: input.maxOutputTokens,
          signal: input.signal,
          tier,
          cacheKey: `ss-${input.user.type}-${input.user.id}-${input.channel}`,
          onText: (delta) => guard.push(delta),
        });
      }
      throw error;
    });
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
      costUsd: answer.costUsd,
      latencyMs: answer.latencyMs,
      finishReason: answer.finishReason,
      conversationId: input.conversationId,
    }).catch((error: unknown) => log.warn({ err: error, event: "agent.ledger_failed" }, "An agent step was not recorded"));
    return answer;
  };

  let final = false;
  for (let index = 0; index < input.maxSteps && !final; index += 1) {
    input.signal.throwIfAborted();
    const answer = await step(true);
    guard.flush();
    if (!answer.calls.length) {
      final = true;
      break;
    }
    items.push({ role: "model", text: answer.text, calls: answer.calls, raw: answer.raw });
    const results: Array<{ id: string; name: string; response: Record<string, unknown> }> = [];
    for (const call of answer.calls) {
      input.sink({ type: "status", status: STATUS_BY_TOOL[call.name] ?? "thinking" });
      toolsUsed.push(call.name);
      const tool = tools.get(call.name);
      if (!tool) {
        results.push({ id: call.id, name: call.name, response: { ok: false, error: "unknown_tool" } });
        continue;
      }
      try {
        const outcome = await tool.run(call.args, ctx);
        if (outcome.costUsd) usage.toolCostUsd += outcome.costUsd;
        const draftId = outcome.card?.kind === "draft" ? outcome.card.draftId : undefined;
        const block = blockOf(outcome.card, draftId ? drafts.get(draftId) : undefined, undoUntil);
        if (block) {
          blocks.push(block);
          input.sink({ type: "block", block });
        }
        results.push({ id: call.id, name: call.name, response: toolResponse(outcome.response) });
      } catch (error) {
        if (input.signal.aborted) throw error;
        log.warn({ err: error, event: "agent.tool_failed", tool: call.name }, "An agent tool failed");
        results.push({ id: call.id, name: call.name, response: { ok: false, error: "tool_failed", say: "الجزء ده مش متاح دلوقتي. قول كده بوضوح." } });
      }
    }
    items.push({ role: "tool", results });
    // A turn that only recorded what the user said is done: the receipt says it, and a model step to say "اتسجل"
    // again would cost time and money for words the reader already settled.
    const receipts = blocks.filter((block) => block.kind === "receipt");
    if (
      answer.calls.every((call) => call.name === "record_draft") &&
      results.every((result) => result.response.saved === true) &&
      receipts.length > 0
    ) {
      const said = receiptSentence(receipts);
      guard.push(said);
      guard.flush();
      final = true;
      break;
    }
  }
  // Out of steps with tools still asked for: one last step answers from what was read.
  if (!final) {
    items.push({ role: "user", text: "(ملاحظة من التطبيق: جاوب دلوقتي من اللي قريته، من غير أدوات تانية.)" });
    await step(false);
    guard.flush();
  }

  if (!written.trim()) {
    const fallback = guard.stats.blockedSentences
      ? "مقدرتش أأكد الأرقام دي من بياناتك دلوقتي. جرّب تسأل بشكل أضيق، زي «صرفت كام على الأكل الشهر ده؟»."
      : "مقدرتش أوصل لإجابة دلوقتي. جرّب تاني كمان شوية.";
    written = fallback;
    input.sink({ type: "delta", text: fallback });
  }
  // The answer is the read-back of a draft made in it: a typed yes after it counts.
  drafts.heardAssistant(written);

  const executed = drafts
    .snapshot()
    .drafts.filter((draft) => draft.status === "executed" && (draft.settledAt ?? 0) >= now().getTime() - 5 * 60_000);
  const recordedExpenseIds = executed.filter((draft) => draft.kind === "expenses").flatMap((draft) => draft.resultIds ?? []);
  const ledgerChanged = executed.length > 0;

  const ledgerState = ledger.snapshot();
  return {
    text: written.trim(),
    blocks,
    state: {
      ledger: { ...ledgerState, facts: ledgerState.facts.slice(-120), userValues: ledgerState.userValues.slice(-60) },
      drafts: drafts.snapshot(),
      pendingClarification: pendingClarification.current,
      recordsSeen: records.seen,
      ...(pinned ? { route: pinned } : {}),
    },
    usage,
    guard: guard.stats,
    toolsUsed,
    recordedExpenseIds,
    ledgerChanged,
  };
}
