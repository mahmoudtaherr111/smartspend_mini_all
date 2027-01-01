/**
 * How a call's turns flow over a real socket: tool answers sent as each is ready, the screen's state following the
 * work rather than a timer, the extended-thinking model's IN_PROGRESS and IDLE, app notes that wait for the model
 * to be idle, and a slow write that is never reported as failed.
 */
import { TRPCError } from "@trpc/server";
import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import type { VoiceCard } from "../../../../contracts/voice-protocol";
import {
  FakeGeminiLive,
  type FakeLiveConnection,
} from "../../../../tests/helpers/fake-gemini-live";
import { AppClient, until } from "../../../../tests/helpers/voice-app-client";
import { GeminiLiveEngine } from "../engine/gemini-live";
import {
  CallSession,
  type CallBrain,
  type CallSessionDeps,
  type StoredCall,
  type ToolRunOutcome,
} from "./call-session";
import type { CallPersistence } from "./persistence";
import type { ProjectFailure } from "./project-faults";
import { createVoiceSocketHandler } from "./socket";
import type { TicketPayload } from "./start-call";

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Tools by name: how long each takes and what it answers (or throws). */
type ToolPlan = Record<string, { ms: number; outcome?: ToolRunOutcome; error?: Error }>;

function brainFor(
  tools: ToolPlan,
  cardNote = "(ملاحظة من التطبيق: المستخدم أكد من الشاشة.)",
  onAssistantWords?: CallBrain["onAssistantWords"],
  draftStore?: Map<string, Extract<VoiceCard, { kind: "draft" }>>,
): CallBrain {
  return {
    async prepare() {
      return {
        instruction: "انتي لوجي",
        tools: Object.keys(tools).map((name) => ({
          name,
          description: name,
          parameters: { type: "object", properties: {} },
        })),
      };
    },
    openingNote: () => "[greet]",
    refreshInstruction: async () => "انتي لوجي [fresh facts]",
    replyNudge: () => "[answer now]",
    writes: (name) => name === "confirm",
    forgotten: () => ["مرتبه بينزل يوم 25"],
    draftCards: () => (draftStore ? [...draftStore.values()] : []),
    draftCard: (draftId) => draftStore?.get(draftId) ?? null,
    ...(onAssistantWords ? { onAssistantWords } : {}),
    async runTool(call) {
      const plan = tools[call.name];
      await delay(plan.ms);
      if (plan.error) throw plan.error;
      return plan.outcome!;
    },
    async onCardAction(action, draftId) {
      const existing = draftStore?.get(draftId);
      if (action === "cancel" && existing && existing.status !== "pending") {
        return null;
      }
      const card: Extract<VoiceCard, { kind: "draft" }> = {
        ...(existing ?? {
          kind: "draft" as const,
          draftId,
          title: "تسجيل",
          items: [],
          expiresAt: new Date().toISOString(),
        }),
        status: action === "cancel" ? "cancelled" : "executed",
      };
      draftStore?.set(draftId, card);
      return { card, note: cardNote };
    },
  };
}

const incidents: string[] = [];
const persistence: CallPersistence = {
  async markLive() {},
  async checkpoint() {},
  async finalize() {},
  async incident(_call, kind) {
    incidents.push(kind);
  },
};

describe("a call's turns", () => {
  let fake: FakeGeminiLive;
  let server: Server;
  let url: string;
  let tools: ToolPlan = {};
  let assistantSpeechCheck: CallBrain["onAssistantWords"] | undefined;
  let draftStore: Map<string, Extract<VoiceCard, { kind: "draft" }>> | undefined;
  let pauseTimeoutMs: number | undefined;
  let maxTotalPausedMs: number | undefined;
  let maxPausesPerCall: number | undefined;
  let wrapEngine:
    | ((engine: GeminiLiveEngine, index: number) => GeminiLiveEngine)
    | undefined;
  let engineCount = 0;
  /** The projects a call may use, by key; empty means one key and no seats, as most tests need. */
  let projectKeys: string[] = [];
  const refusals: string[] = [];
  const failures: ProjectFailure[] = [];
  let moves = 0;
  const tickets = new Map<string, TicketPayload>();
  const saved = new Map<string, Array<{ role: string; text: string }>>();
  const states = new Map<string, StoredCall>();

  beforeEach(async () => {
    incidents.length = 0;
    assistantSpeechCheck = undefined;
    draftStore = undefined;
    pauseTimeoutMs = undefined;
    maxTotalPausedMs = undefined;
    maxPausesPerCall = undefined;
    wrapEngine = undefined;
    engineCount = 0;
    projectKeys = [];
    refusals.length = 0;
    failures.length = 0;
    moves = 0;
    fake = await FakeGeminiLive.start({ quotaKeys: ["full-key"], rejectKeys: ["bad-key"], brokenKeys: ["broken-key"] });
    const sessionDeps = (): CallSessionDeps => ({
      createEngine: () => {
        const engine = new GeminiLiveEngine({
          apiKeys: [projectKeys[0] ?? "test-key"],
          url: fake.url,
        });
        const idx = engineCount++;
        return wrapEngine ? wrapEngine(engine, idx) : engine;
      },
      seat: {
        hold: async () => projectKeys.length > 0 || refusals.length === 0,
        release: async () => undefined,
        refused: async (_model, failure) => {
          refusals.push(`${failure.kind}:${projectKeys.shift()}`);
          failures.push(failure);
          return projectKeys.length > 0;
        },
        moved: () => void (moves += 1),
      },
      brain: brainFor(tools, undefined, (...args) => assistantSpeechCheck?.(...args) ?? null, draftStore),
      persistence,
      saveState: async (callId, state) => {
        states.set(callId, JSON.parse(JSON.stringify(state)));
      },
      loadState: async (callId) => states.get(callId) ?? null,
      deleteState: async (callId) => {
        states.delete(callId);
      },
      saveTranscript: async (callId, lines) => {
        saved.set(callId, lines);
      },
      replyWaitMs: 150,
      toolTimeoutMs: 250,
      ...(pauseTimeoutMs !== undefined ? { pauseTimeoutMs } : {}),
      ...(maxTotalPausedMs !== undefined ? { maxTotalPausedMs } : {}),
      ...(maxPausesPerCall !== undefined ? { maxPausesPerCall } : {}),
    });
    const handle = createVoiceSocketHandler({
      sessionDeps,
      takeTicket: async (ticket) => tickets.get(ticket) ?? null,
      loadState: async (callId) => states.get(callId) ?? null,
      silenceLimitMs: 45_000,
    });
    server = createServer();
    const wss = new WebSocketServer({ server });
    wss.on("connection", (ws) => handle(ws));
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await fake.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function startCall(
    model = "gemini-4-live",
    thinkingLevel: TicketPayload["thinkingLevel"] = "minimal",
    plan: TicketPayload["plan"] = "pro",
  ): Promise<{ app: AppClient; live: FakeLiveConnection }> {
    const ticket = `tk_${Math.random().toString(36).slice(2, 14)}`;
    tickets.set(ticket, {
      callId: `vc_flow${Math.random().toString(36).slice(2, 12)}`,
      userId: 7,
      userType: "local",
      plan,
      role: "user",
      model,
      voiceName: "ar-eg-csagent-2",
      thinkingLevel,
      maxSeconds: 120,
      costBudgetUsd: null,
      client: "web",
    });
    const session = fake.nextSession();
    session.catch(() => undefined);
    const app = await AppClient.connect(url);
    app.send({ type: "hello", v: 2, ticket, codecs: ["pcm16"], client: "web" });
    await app.waitFor("ready");
    const live = await session;
    await live.waitFor(
      (m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[greet]",
    );
    return { app, live };
  }

  const stateLog = (app: AppClient) =>
    app.messages.flatMap((m) => (m.type === "state" ? [m.state] : []));
  const toolAnswers = (live: FakeLiveConnection) =>
    live.received.flatMap(
      (m) => m.toolResponse?.functionResponses.map((r) => r.id) ?? [],
    );
  const notesSent = (live: FakeLiveConnection) =>
    live.received.flatMap(
      (m) =>
        m.clientContent?.turns?.flatMap((t) => t.parts.map((p) => p.text)) ??
        [],
    );

  it("saves what the user forgot with the words, for the summary to leave out", async () => {
    tools = {};
    const { app, live } = await startCall();
    app.send({ type: "text", text: "انسى موضوع المرتب" });
    live.sendAudio(Buffer.from([1]));
    live.sendTurnComplete();
    app.send({ type: "end" });
    await app.waitFor("ended");
    const lines = [...saved.values()].at(-1)!;
    expect(lines.at(-1)).toEqual({
      role: "forgotten",
      text: "مرتبه بينزل يوم 25",
    });
  });

  it("starts on another project when Google refuses the first for quota and the second for its key", async () => {
    tools = {};
    projectKeys = ["full-key", "bad-key", "good-key"];
    const { app, live } = await startCall();
    expect(live.apiKey).toBe("good-key");
    expect(refusals).toEqual(["quota:full-key", "key:bad-key"]);
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("goes on, on another project, with its words so far when Google closes the live session for quota", async () => {
    tools = {};
    projectKeys = ["first-key", "second-key"];
    const { app, live } = await startCall();
    app.send({ type: "text", text: "صرفت مية جنيه" });
    await live.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "صرفت مية جنيه");
    const next = fake.nextSession();
    live.socket.close(1011, "You exceeded your current quota, please check your plan and billing details.");
    const second = await next;
    expect(second.apiKey).toBe("second-key");
    // A new session (the old project's handle means nothing here) that hears the words so far, then the return note.
    expect(second.setup.sessionResumption?.handle).toBeUndefined();
    await second.waitFor((m) => Boolean(m.clientContent?.turns?.some((t) => t.parts[0].text === "صرفت مية جنيه")));
    await second.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[greet]");
    expect(moves).toBe(1);
    expect(app.messages.some((m) => m.type === "ended")).toBe(false);
    // The call works on the new project.
    app.send({ type: "text", text: "وكمان خمسين" });
    await second.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "وكمان خمسين");
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("starts on another project when the first one's errors are not a refusal, and says what Google said", async () => {
    tools = {};
    projectKeys = ["broken-key", "good-key"];
    const { app, live } = await startCall();
    expect(live.apiKey).toBe("good-key");
    expect(failures).toEqual([{ kind: "fault", reason: "closed_before_setup_1008", detail: "models/gemini-4-live is not found for this project" }]);
    expect(moves).toBe(1);
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("goes on, on another project, when the live line drops and does not come back", async () => {
    tools = {};
    projectKeys = ["first-key", "second-key"];
    const { app, live } = await startCall();
    app.send({ type: "text", text: "صرفت مية جنيه" });
    await live.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "صرفت مية جنيه");
    // No resumption handle was given yet, so the engine cannot come back by itself.
    const next = fake.nextSession();
    live.socket.terminate();
    const second = await next;
    expect(second.apiKey).toBe("second-key");
    await second.waitFor((m) => Boolean(m.clientContent?.turns?.some((t) => t.parts[0].text === "صرفت مية جنيه")));
    expect(refusals).toEqual(["fault:first-key"]);
    expect(app.messages.some((m) => m.type === "ended")).toBe(false);
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("reports the last project's failure too, and ends when no project opens the call", async () => {
    tools = {};
    projectKeys = ["broken-key", "bad-key"];
    const failed = startCall().catch((error: Error) => error);
    await until(() => refusals.length === 2);
    expect(refusals).toEqual(["fault:broken-key", "key:bad-key"]);
    expect(await failed).toBeInstanceOf(Error);
  });

  it("ends the call, saying why, when Google closes it for quota and no other project is left", async () => {
    tools = {};
    projectKeys = ["only-key"];
    const { app, live } = await startCall();
    live.socket.close(1011, "You exceeded your current quota, please check your plan and billing details.");
    const ended = await app.waitFor("ended");
    expect(ended).toMatchObject({ reason: "provider" });
    expect(app.messages.some((m) => m.type === "notice" && m.message.includes("حد الاستخدام"))).toBe(true);
  });

  it("sends a quick answer at once instead of holding it behind a slow one", async () => {
    tools = {
      fast: { ms: 10, outcome: { response: { ok: true, n: 1 } } },
      slow: { ms: 200, outcome: { response: { ok: true, n: 2 } } },
    };
    const { app, live } = await startCall();
    live.sendToolCall([
      { id: "slow1", name: "slow" },
      { id: "fast1", name: "fast" },
    ]);
    await live.waitFor((m) =>
      Boolean(m.toolResponse?.functionResponses.some((r) => r.id === "fast1")),
    );
    // The fast answer went out alone, while the slow tool still works.
    expect(toolAnswers(live)).toEqual(["fast1"]);
    await live.waitFor((m) =>
      Boolean(m.toolResponse?.functionResponses.some((r) => r.id === "slow1")),
    );
    expect(toolAnswers(live)).toEqual(["fast1", "slow1"]);
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("stays on thinking while a tool outlasts the reply wait, and only then waits for the answer", async () => {
    tools = { slow: { ms: 200, outcome: { response: { ok: true } } } };
    const { app, live } = await startCall();
    app.send({ type: "text", text: "صرفت كام؟" });
    live.sendToolCall([{ id: "s1", name: "slow" }]);
    live.sendTurnComplete();
    // replyWaitMs is 150: the old timer, started at the call, said "listening" here while the tool still worked.
    await delay(180);
    expect(stateLog(app).at(-1)).toBe("thinking");
    await live.waitFor((m) => Boolean(m.toolResponse));
    live.sendAudio(Buffer.from([1, 2]));
    live.sendTurnComplete();
    await until(() => stateLog(app).at(-1) === "listening");
    expect(incidents).not.toContain("no_reply_after_tool");
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("follows a thinking session: speaking a line is not the end of the task, IDLE is", async () => {
    tools = {};
    const { app, live } = await startCall("gemini-4-live", "low");
    app.send({ type: "text", text: "أقدر أشتري موبايل؟" });
    live.sendInteractionStatus("IN_PROGRESS");
    live.sendAudio(Buffer.from([1, 2]));
    // A filler line ends; the model is still working.
    live.sendTurnComplete("IN_PROGRESS");
    await until(
      () =>
        stateLog(app).at(-1) === "thinking" &&
        stateLog(app).includes("speaking"),
    );
    await delay(50);
    expect(stateLog(app).at(-1)).toBe("thinking");
    live.sendAudio(Buffer.from([3, 4]));
    live.sendTurnComplete("IDLE");
    await until(() => stateLog(app).at(-1) === "listening");
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("holds the note about a tap until the model is idle, instead of cutting it off", async () => {
    tools = {};
    const { app, live } = await startCall("gemini-3.8-live-extended-thinking");
    app.send({ type: "text", text: "سجل خمسين أكل" });
    live.sendInteractionStatus("IN_PROGRESS");
    live.sendAudio(Buffer.from([1, 2]));
    app.send({ type: "confirm", draftId: "dr_abcdefgh" });
    await app.waitFor("card");
    await delay(50);
    // Sent now it would be a complete user turn, which stops the sentence being spoken.
    expect(notesSent(live)).not.toContain(
      "(ملاحظة من التطبيق: المستخدم أكد من الشاشة.)",
    );
    live.sendTurnComplete("IDLE");
    await live.waitFor(
      (m) =>
        m.clientContent?.turns?.[0]?.parts?.[0]?.text ===
        "(ملاحظة من التطبيق: المستخدم أكد من الشاشة.)",
    );
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("tells a model that stays silent after its tool answers to answer, once a request, then gives up waiting", async () => {
    tools = {
      read_balance: {
        ms: 10,
        outcome: { response: { ok: true, balance: 5000 } },
      },
    };
    const { app, live } = await startCall();
    app.send({ type: "text", text: "معايا كام؟" });
    live.sendToolCall([{ id: "b1", name: "read_balance" }]);
    await live.waitFor((m) => Boolean(m.toolResponse));
    // replyWaitMs is 150: the silence is nudged once.
    await live.waitFor(
      (m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[answer now]",
      2_000,
    );
    expect(stateLog(app).at(-1)).toBe("thinking");
    // Still silent: the screen goes back to listening, and no second nudge is sent.
    await until(() => stateLog(app).at(-1) === "listening", 2_000);
    expect(
      notesSent(live).filter((text) => text === "[answer now]"),
    ).toHaveLength(1);
    expect(
      incidents.filter((kind) => kind === "no_reply_after_tool"),
    ).toHaveLength(2);
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("tells a model that does not answer the user's turn at all to answer it", async () => {
    const { app, live } = await startCall();
    // gemini-4-live may choose to stay silent on a turn («لا الغي»): no tool, no audio.
    app.send({ type: "text", text: "لا الغي" });
    await live.waitFor(
      (m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[answer now]",
      2_000,
    );
    expect(incidents).toContain("no_reply_after_turn");
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("tells the model a read answers the request the user replaced while it ran", async () => {
    tools = {
      read_balance: {
        ms: 150,
        outcome: { response: { ok: true, balance: 5000 } },
      },
      read_commitments: {
        ms: 10,
        outcome: { response: { ok: true, due: 3000 } },
      },
    };
    const { app, live } = await startCall();
    app.send({ type: "text", text: "معايا كام؟" });
    live.sendToolCall([{ id: "b1", name: "read_balance" }]);
    await delay(40);
    app.send({ type: "text", text: "لا استنى، قولي الالتزامات بس" });
    await delay(20);
    live.sendToolCall([{ id: "c1", name: "read_commitments" }]);
    const answers = async (id: string) =>
      (
        await live.waitFor((m) =>
          Boolean(m.toolResponse?.functionResponses.some((r) => r.id === id)),
        )
      ).toolResponse!.functionResponses.find((r) => r.id === id)!.response;
    expect(await answers("c1")).not.toHaveProperty("earlier_request");
    expect(await answers("b1")).toMatchObject({
      ok: true,
      balance: 5000,
      earlier_request: expect.stringContaining("طلب قبل"),
    });
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("refreshes the call's facts in the live session after a write lands", async () => {
    tools = { confirm: { ms: 10, outcome: { response: { ok: true, done: "اتسجل" } } } };
    const { app, live } = await startCall();
    app.send({ type: "text", text: "آه سجلها" });
    live.sendToolCall([{ id: "w1", name: "confirm" }]);
    const update = await live.waitFor((m) => Boolean((m as { contextUpdate?: unknown }).contextUpdate));
    expect(JSON.stringify(update)).toContain("[fresh facts]");
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("refreshes CALL FACTS before notifying the model when the user confirms a draft from the screen card", async () => {
    const { app, live } = await startCall();
    live.sendAudio(Buffer.from([1]));
    live.sendTurnComplete();
    await until(() => stateLog(app).at(-1) === "listening");
    app.send({ type: "confirm", draftId: "dr_card1234" });
    const update = await live.waitFor((m) => Boolean((m as { contextUpdate?: unknown }).contextUpdate));
    expect(JSON.stringify(update)).toContain("[fresh facts]");
    await live.waitFor((m) => (m.clientContent?.turns?.[0]?.parts?.[0]?.text ?? "").includes("أكد من الشاشة"));
    const updateIdx = live.received.findIndex((m) => Boolean((m as { contextUpdate?: unknown }).contextUpdate));
    const noteIdx = live.received.findIndex((m) =>
      (m.clientContent?.turns?.[0]?.parts?.[0]?.text ?? "").includes("أكد من الشاشة"),
    );
    expect(updateIdx).toBeGreaterThanOrEqual(0);
    expect(updateIdx).toBeLessThan(noteIdx);
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("clears INTERRUPT scheduling after the first parallel tool result so a second tool never cuts it off", async () => {
    tools = {
      fast_read: { ms: 20, outcome: { response: { ok: true, value: 1 } } },
      slow_read: { ms: 90, outcome: { response: { ok: true, value: 2 } } },
    };
    const { app, live } = await startCall();
    app.send({ type: "text", text: "راجع الاتنين" });
    live.sendToolCall([
      { id: "t1", name: "fast_read" },
      { id: "t2", name: "slow_read" },
    ]);
    // Model finishes its pre-tool turn while both tools are still running.
    live.sendTurnComplete();
    const first = await live.waitFor((m) => Boolean(m.toolResponse?.functionResponses.some((r) => r.id === "t1")));
    const second = await live.waitFor((m) => Boolean(m.toolResponse?.functionResponses.some((r) => r.id === "t2")));
    expect(first.toolResponse?.functionResponses[0].response).toMatchObject({ scheduling: "INTERRUPT" });
    expect(second.toolResponse?.functionResponses[0].response).toMatchObject({ scheduling: "WHEN_IDLE" });
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("caps interrupting spoken-number corrections at one per user request to prevent self-interruption loops", async () => {
    assistantSpeechCheck = (text) =>
      text.includes("180")
        ? { note: "الرقم الصح 100 مش 180", incident: { spoken: 180, actual: 100 } }
        : null;
    const { app, live } = await startCall();
    app.send({ type: "text", text: "صرفت كام النهارده" });
    live.sendOutputTranscript("مصروف النهارده 180 جنيه");
    await live.waitFor((m) => (m.clientContent?.turns?.[0]?.parts?.[0]?.text ?? "").includes("الرقم الصح 100"));
    // A second mismatch inside the same user request records the incident but does not interrupt a second time.
    live.sendOutputTranscript("معلش هو 180 جنيه");
    await until(() => incidents.filter((k) => k === "spoken_number_mismatch").length === 2);
    await delay(30);
    const correctionsBeforeNewTurn = live.received.filter((m) =>
      (m.clientContent?.turns?.[0]?.parts?.[0]?.text ?? "").includes("الرقم الصح 100"),
    );
    expect(correctionsBeforeNewTurn).toHaveLength(1);
    // Once a new user request starts, a correction note is allowed again.
    app.send({ type: "text", text: "تأكد تاني" });
    live.sendOutputTranscript("لسه 180 جنيه");
    await until(
      () =>
        live.received.filter((m) =>
          (m.clientContent?.turns?.[0]?.parts?.[0]?.text ?? "").includes("الرقم الصح 100"),
        ).length === 2,
    );
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("never calls a slow write failed: the model hears it is still running, then how it ended", async () => {
    const card: VoiceCard = {
      kind: "draft",
      draftId: "dr_abcdefgh",
      title: "تسجيل",
      items: [],
      status: "executed",
      expiresAt: new Date().toISOString(),
    };
    tools = {
      confirm: {
        ms: 400,
        outcome: { response: { ok: true, done: "اتسجل أكل بخمسين" }, card },
      },
    };
    const { app, live } = await startCall();
    live.sendToolCall([{ id: "c1", name: "confirm" }]);
    const first = await live.waitFor((m) => Boolean(m.toolResponse));
    expect(first.toolResponse?.functionResponses[0].response).toMatchObject({
      ok: false,
      error: "still_running",
    });
    // The write lands after its time limit: the card shows it and the model is told once it is idle.
    await until(() =>
      app.messages.some(
        (m) =>
          m.type === "card" &&
          m.card.kind === "draft" &&
          m.card.status === "executed",
      ),
    );
    live.sendAudio(Buffer.from([1]));
    live.sendTurnComplete();
    await live.waitFor((m) =>
      (m.clientContent?.turns?.[0]?.parts?.[0]?.text ?? "").includes(
        "اتعملت: اتسجل أكل بخمسين",
      ),
    );
    expect(incidents).toContain("tool_slow_write");
    expect(incidents).not.toContain("tool_error");
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("never says a late write failed when the database stopped answering it", async () => {
    tools = { confirm: { ms: 400, outcome: { response: { ok: false, error: "unknown_outcome" } } } };
    const { app, live } = await startCall();
    live.sendToolCall([{ id: "c1", name: "confirm" }]);
    await live.waitFor((m) => Boolean(m.toolResponse));
    await new Promise((resolve) => setTimeout(resolve, 600));
    live.sendAudio(Buffer.from([1]));
    live.sendTurnComplete();
    await live.waitFor((m) =>
      (m.clientContent?.turns?.[0]?.parts?.[0]?.text ?? "").includes("مش مؤكد إن العملية"),
    );
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("hands server policy refusals to the model and strips upgrade wording for paid plans", async () => {
    const allowanceMessage =
      "رصيد الذكاء الاصطناعي بتاع الشهر ده خلص. هيرجع أول الشهر الجاي، أو تقدر ترقّي لـ Pro.";
    tools = {
      record_draft: {
        ms: 5,
        error: new TRPCError({
          code: "FORBIDDEN",
          message: allowanceMessage,
          cause: { limitKind: "ai_tokens" },
        }),
      },
    };

    // Free caller gets the full refusal including upgrade wording.
    const freeCall = await startCall("gemini-4-live", "minimal", "free");
    freeCall.live.sendToolCall([{ id: "t1", name: "record_draft" }]);
    const freeReply = await freeCall.live.waitFor((m) => Boolean(m.toolResponse));
    const freeResp = freeReply.toolResponse?.functionResponses[0].response as Record<string, unknown>;
    expect(freeResp.ok).toBe(false);
    expect(freeResp.error).toBe("ai_tokens");
    expect(String(freeResp.say)).toContain("رصيد الذكاء الاصطناعي بتاع الشهر ده خلص");
    expect(String(freeResp.say)).toContain("ترقّي");
    freeCall.app.send({ type: "end" });
    await freeCall.app.waitFor("ended");

    // Paid caller hears the refusal without an upgrade pitch.
    const proCall = await startCall("gemini-4-live", "minimal", "pro");
    proCall.live.sendToolCall([{ id: "t2", name: "record_draft" }]);
    const proReply = await proCall.live.waitFor((m) => Boolean(m.toolResponse));
    const proResp = proReply.toolResponse?.functionResponses[0].response as Record<string, unknown>;
    expect(proResp.ok).toBe(false);
    expect(proResp.error).toBe("ai_tokens");
    expect(String(proResp.say)).toContain("رصيد الذكاء الاصطناعي بتاع الشهر ده خلص");
    expect(String(proResp.say)).not.toContain("ترقّي");
    proCall.app.send({ type: "end" });
    await proCall.app.waitFor("ended");
  });

  it("re-sends recent draft cards on resume so neither executed nor pending taps stay stuck", async () => {
    const pendingCard: Extract<VoiceCard, { kind: "draft" }> = {
      kind: "draft",
      draftId: "dr_resume_1234",
      title: "تسجيل ميزانية",
      items: [{ label: "أكل", amount: 1500 }],
      status: "pending",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    draftStore = new Map([[pendingCard.draftId, pendingCard]]);
    tools = {};

    const { app } = await startCall();
    const ready = app.messages.find((m) => m.type === "ready");
    if (!ready || ready.type !== "ready") throw new Error("expected ready");

    // Tap arrives, executes, and socket drops immediately before app inspects the result.
    app.send({ type: "confirm", draftId: pendingCard.draftId });
    await until(() => draftStore?.get(pendingCard.draftId)?.status === "executed");
    app.ws.terminate();
    await delay(50);

    // Reconnect: server sends the current executed card right after ready.
    const nextSession = fake.nextSession();
    nextSession.catch(() => undefined);
    const reconnected = await AppClient.connect(url);
    reconnected.send({
      type: "hello",
      v: 2,
      resume: { callId: ready.callId, token: ready.resumeToken },
      codecs: ["pcm16"],
      client: "android",
    });
    await reconnected.waitFor("ready");
    await until(() =>
      reconnected.messages.some(
        (m) =>
          m.type === "card" &&
          m.card.kind === "draft" &&
          m.card.draftId === pendingCard.draftId &&
          m.card.status === "executed",
      ),
    );

    // A stale cancel on an already-executed draft still echoes its true executed status back.
    const cardsBefore = reconnected.messages.filter((m) => m.type === "card").length;
    reconnected.send({ type: "cancel", draftId: pendingCard.draftId });
    await until(() => reconnected.messages.filter((m) => m.type === "card").length > cardsBefore);
    const latest = reconnected.messages.filter((m) => m.type === "card").at(-1);
    expect(latest?.type === "card" && latest.card.kind === "draft" && latest.card.status).toBe("executed");

    reconnected.send({ type: "end" });
    await reconnected.waitFor("ended");
  });

  it("pauses the meter and provider session on audio interruption, resumes on return, and times out if unresumed", async () => {
    tools = {};
    pauseTimeoutMs = 180;
    const { app, live } = await startCall();

    app.send({ type: "pause" });
    await until(() => stateLog(app).includes("paused"));
    await until(() => live.socket.readyState >= 2);

    // Wait while paused (100 ms), then resume on a new provider session.
    const resumedSession = fake.nextSession();
    resumedSession.catch(() => undefined);
    await delay(100);
    app.send({ type: "resume" });
    const live2 = await resumedSession;
    await until(() => stateLog(app).at(-1) === "listening");
    expect(live2.socket.readyState).toBe(1);

    // Pausing again and not resuming ends the call as inactive without billing the paused stretch.
    app.send({ type: "pause" });
    const ended = await app.waitFor("ended");
    expect(ended.reason).toBe("inactive");
    expect(ended.summary?.billedSeconds ?? 99).toBeLessThanOrEqual(2);
  });

  it("caps cumulative paused time across multiple pause/resume cycles and ends as inactive without billing pauses", async () => {
    tools = {};
    pauseTimeoutMs = 600;
    maxTotalPausedMs = 450;
    maxPausesPerCall = 10;
    const { app, live } = await startCall();

    // Pause 1: ~130 ms (well under single pauseTimeoutMs=600).
    app.send({ type: "pause" });
    await until(() => stateLog(app).at(-1) === "paused");
    await until(() => live.socket.readyState >= 2);
    await delay(130);

    const session2 = fake.nextSession();
    session2.catch(() => undefined);
    app.send({ type: "resume" });
    const live2 = await session2;
    await until(() => stateLog(app).at(-1) === "listening");

    // Pause 2: ~130 ms (cumulative ~280-340 ms, leaving ~110-170 ms in the 450 ms budget).
    app.send({ type: "pause" });
    await until(() => stateLog(app).at(-1) === "paused");
    await until(() => live2.socket.readyState >= 2);
    await delay(130);

    const session3 = fake.nextSession();
    session3.catch(() => undefined);
    app.send({ type: "resume" });
    const live3 = await session3;
    await until(() => stateLog(app).at(-1) === "listening");

    // Pause 3: capped by remaining cumulative budget, not a fresh 600 ms timer.
    const thirdPauseAt = Date.now();
    app.send({ type: "pause" });
    const ended = await app.waitFor("ended");
    const elapsedMs = Date.now() - thirdPauseAt;
    expect(ended.reason).toBe("inactive");
    expect(elapsedMs).toBeLessThan(400);
    expect(ended.summary?.billedSeconds ?? 99).toBeLessThanOrEqual(2);
    expect(live3.socket.readyState).toBeGreaterThanOrEqual(2);
  });

  it("caps pause/resume cycles per call and preserves pause counters across reconnect and restore", async () => {
    tools = {};
    pauseTimeoutMs = 500;
    maxTotalPausedMs = 5_000;
    maxPausesPerCall = 2;
    const { app, live } = await startCall();
    const ready = app.messages.find((m) => m.type === "ready");
    if (!ready || ready.type !== "ready") throw new Error("expected ready");

    // Pause 1 -> resume.
    app.send({ type: "pause" });
    await until(() => stateLog(app).at(-1) === "paused");
    await until(() => live.socket.readyState >= 2);
    await delay(40);
    const session2 = fake.nextSession();
    session2.catch(() => undefined);
    app.send({ type: "resume" });
    await session2;
    await until(() => stateLog(app).at(-1) === "listening");

    // Drop the socket and reconnect: pauseCount and totalPausedMs must persist in StoredCall.
    app.ws.terminate();
    await delay(50);
    const storedAfterDrop = states.get(ready.callId);
    expect(storedAfterDrop?.pauseCount).toBe(1);
    expect(storedAfterDrop?.totalPausedMs ?? 0).toBeGreaterThanOrEqual(25);

    const sessionAfterReconnect = fake.nextSession();
    sessionAfterReconnect.catch(() => undefined);
    const reconnected = await AppClient.connect(url);
    reconnected.send({
      type: "hello",
      v: 2,
      resume: { callId: ready.callId, token: ready.resumeToken },
      codecs: ["pcm16"],
      client: "android",
    });
    await reconnected.waitFor("ready");
    const liveReconnected = await sessionAfterReconnect;
    await liveReconnected.waitFor(
      (m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[greet]",
    );

    // Pause 2 (hits maxPausesPerCall=2) -> resume.
    reconnected.send({ type: "pause" });
    await until(() => stateLog(reconnected).at(-1) === "paused");
    await until(() => liveReconnected.socket.readyState >= 2);
    await delay(30);
    const session4 = fake.nextSession();
    session4.catch(() => undefined);
    reconnected.send({ type: "resume" });
    await session4;
    await until(() => stateLog(reconnected).at(-1) === "listening");

    // Verify CallSession.restore also preserves pause counters across server handoff.
    const storedAtCap = states.get(ready.callId);
    expect(storedAtCap?.pauseCount).toBe(2);
    expect(storedAtCap?.totalPausedMs ?? 0).toBeGreaterThanOrEqual(50);

    // Pause 3 exceeds maxPausesPerCall=2 and ends cleanly as inactive.
    reconnected.send({ type: "pause" });
    const ended = await reconnected.waitFor("ended");
    expect(ended.reason).toBe("inactive");

    // Restoring a StoredCall that already reached the pause cap still enforces it on a new server.
    const restoredMessages: Array<{ type: string; reason?: string; state?: string }> = [];
    const restoredChannel = {
      open: true,
      sendJson(message: { type: string; reason?: string; state?: string }) {
        restoredMessages.push(message);
      },
      sendAudio() {},
      close() {
        restoredChannel.open = false;
      },
    };
    const restoredSession = CallSession.restore(
      { ...storedAtCap!, owner: "other-server" },
      {
        createEngine: () => new GeminiLiveEngine({ apiKeys: ["test-key"], url: fake.url }),
        brain: brainFor({}),
        persistence,
        saveState: async () => "saved",
        loadState: async () => null,
        deleteState: async () => undefined,
        saveTranscript: async () => undefined,
        pauseTimeoutMs: 500,
        maxTotalPausedMs: 5_000,
        maxPausesPerCall: 2,
      },
    );
    const restoredLivePromise = fake.nextSession();
    restoredLivePromise.catch(() => undefined);
    await restoredSession.attach(restoredChannel, true);
    await restoredLivePromise;
    await restoredSession.onClientMessage({ type: "pause" });
    expect(restoredMessages.some((m) => m.type === "ended" && m.reason === "inactive")).toBe(true);
  });

  it("cancels an in-flight resumeFromPause when pause arrives mid-connectEngine and stays paused", async () => {
    tools = {};
    pauseTimeoutMs = 250;
    maxTotalPausedMs = 1_000;
    maxPausesPerCall = 5;

    let enteredResumeConnect!: () => void;
    const resumeConnectStarted = new Promise<void>((resolve) => {
      enteredResumeConnect = resolve;
    });
    let releaseResumeConnect!: () => void;
    const resumeConnectGate = new Promise<void>((resolve) => {
      releaseResumeConnect = resolve;
    });
    let resumeEngineClosed = false;

    wrapEngine = (engine, idx) => {
      if (idx !== 1) return engine;
      const origConnect = engine.connect.bind(engine);
      const origClose = engine.close.bind(engine);
      engine.connect = async (setup) => {
        await origConnect(setup);
        enteredResumeConnect();
        await resumeConnectGate;
      };
      engine.close = () => {
        resumeEngineClosed = true;
        origClose();
      };
      return engine;
    };

    const { app, live } = await startCall();

    // Enter pause #1.
    app.send({ type: "pause" });
    await until(() => stateLog(app).at(-1) === "paused");
    await until(() => live.socket.readyState >= 2);

    // Trigger resume; hold connectEngine(true) mid-flight after the new provider socket connects.
    const resumedSession = fake.nextSession();
    resumedSession.catch(() => undefined);
    app.send({ type: "resume" });
    const live2 = await resumedSession;
    await resumeConnectStarted;
    await until(() => stateLog(app).at(-1) === "reconnecting");

    // A second pause arrives while resumeFromPause() is awaiting connectEngine(true).
    const statesBeforeSecondPause = stateLog(app).length;
    app.send({ type: "pause" });
    await until(() => stateLog(app).length > statesBeforeSecondPause);
    expect(stateLog(app).at(-1)).toBe("paused");
    expect(resumeEngineClosed).toBe(true);
    await until(() => live2.socket.readyState >= 2);

    // Unblock the cancelled connectEngine(true) promise: session must stay paused, never go live.
    releaseResumeConnect();
    await delay(80);
    expect(stateLog(app).at(-1)).toBe("paused");
    expect(stateLog(app).slice(statesBeforeSecondPause)).toEqual(["paused"]);

    // Letting the pause timer expire ends cleanly as inactive with billing stopped.
    const ended = await app.waitFor("ended");
    expect(ended.reason).toBe("inactive");
    expect(ended.summary?.billedSeconds ?? 99).toBeLessThanOrEqual(2);
  });
});
