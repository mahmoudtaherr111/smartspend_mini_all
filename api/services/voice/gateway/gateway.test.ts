import { createServer, type Server } from "http";
import type { AddressInfo } from "net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import { FakeGeminiLive } from "../../../../tests/helpers/fake-gemini-live";
import { AppClient, until } from "../../../../tests/helpers/voice-app-client";
import { GeminiLiveEngine } from "../engine/gemini-live";
import type { CallBrain, CallSessionDeps, StoredCall } from "./call-session";
import type { CallFinal, CallPersistence, CallProgress } from "./persistence";
import { createVoiceSocketHandler } from "./socket";
import type { TicketPayload } from "./start-call";
import type { TranscriptLine } from "./store";

const tickets = new Map<string, TicketPayload>();
const states = new Map<string, StoredCall>();
const transcripts = new Map<string, TranscriptLine[]>();
const rows = { live: [] as string[], checkpoints: [] as CallProgress[], finals: [] as CallFinal[], incidents: [] as string[] };

const persistence: CallPersistence = {
  async markLive(callId) { rows.live.push(callId); },
  async checkpoint(_callId, progress) { rows.checkpoints.push(progress); },
  async finalize(_callId, final) { rows.finals.push(final); },
  async incident(_call, kind) { rows.incidents.push(kind); },
};

function fakeBrain(): CallBrain {
  let executed = false;
  return {
    async prepare() {
      return { instruction: "انت سمارت", tools: [{ name: "money_query", description: "numbers", parameters: { type: "object", properties: {} } }] };
    },
    openingNote: (resumed) => (resumed ? "[continue]" : "[greet]"),
    async runTool(call) {
      executed = true;
      return {
        response: { ok: true, total: 320, spoken: "تلتمية وعشرين" },
        card: { kind: "fact", id: call.id, title: "النهارده", items: [{ label: "المصروف", value: 320 }] },
      };
    },
    summary: () => ({ done: executed ? ["سؤال عن النهارده"] : [], notDone: [] }),
  };
}

function payload(overrides: Partial<TicketPayload> = {}): TicketPayload {
  return {
    callId: `vc_test${Math.random().toString(36).slice(2, 12)}`,
    userId: 7, userType: "local", plan: "pro", role: "user",
    model: "gemini-3.8-live", voiceName: "Kore", thinkingLevel: "low",
    maxSeconds: 120, costBudgetUsd: null, client: "web",
    ...overrides,
  };
}

let makeBrain: () => CallBrain = fakeBrain;

describe("the /api/voice/v2 socket", () => {
  let fake: FakeGeminiLive;
  let server: Server;
  let url: string;
  let graceMs = 2_000;
  let silenceMs = 45_000;

  beforeEach(async () => {
    tickets.clear();
    states.clear();
    transcripts.clear();
    rows.live = [];
    rows.checkpoints = [];
    rows.finals = [];
    rows.incidents = [];
    graceMs = 2_000;
    silenceMs = 45_000;
    makeBrain = fakeBrain;
    fake = await FakeGeminiLive.start();
    const sessionDeps = (): CallSessionDeps => ({
      createEngine: () => new GeminiLiveEngine({ apiKeys: ["test-key"], url: fake.url }),
      brain: makeBrain(),
      persistence,
      saveState: async (callId, state) => { states.set(callId, JSON.parse(JSON.stringify(state))); },
      loadState: async (callId) => states.get(callId) ?? null,
      deleteState: async (callId) => { states.delete(callId); },
      saveTranscript: async (callId, lines) => { transcripts.set(callId, lines); },
      graceMs,
      checkpointMs: 200,
    });
    const handle = createVoiceSocketHandler({
      sessionDeps,
      takeTicket: async (ticket) => {
        const found = tickets.get(ticket) ?? null;
        tickets.delete(ticket);
        return found;
      },
      loadState: async (callId) => states.get(callId) ?? null,
      get silenceLimitMs() {
        return silenceMs;
      },
    });
    server = createServer();
    const wss = new WebSocketServer({ server });
    wss.on("connection", (ws) => handle(ws));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await fake.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function startCall(p = payload()) {
    const ticket = `tk_${Math.random().toString(36).slice(2, 14)}`;
    tickets.set(ticket, p);
    const session = fake.nextSession();
    const app = await AppClient.connect(url);
    app.send({ type: "hello", v: 2, ticket, codecs: ["pcm16"], client: "android" });
    const ready = await app.waitFor("ready");
    const live = await session;
    return { app, live, ready, payload: p };
  }

  it("opens a call on a ticket, greets, answers a tool call and ends with a summary", async () => {
    const { app, live, ready, payload: p } = await startCall();
    expect(ready).toMatchObject({ callId: p.callId, codec: "pcm16", maxSeconds: 120, resumed: false });
    expect(live.setup.inputAudioTranscription).toEqual({});
    await live.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[greet]");
    expect(rows.live).toEqual([p.callId]);

    app.ws.send(Buffer.alloc(640), { binary: true });
    await live.waitFor((m) => Boolean(m.realtimeInput?.audio));
    app.send({ type: "speech_end" });
    await live.waitFor((m) => m.realtimeInput?.audioStreamEnd === true);

    live.sendInputTranscript("صرفت كام النهارده");
    live.sendToolCall([{ id: "t1", name: "money_query", args: { metric: "total", period: "today" } }]);
    const card = await app.waitFor("card");
    expect(card.card).toMatchObject({ kind: "fact", items: [{ label: "المصروف", value: 320 }] });
    const toolReply = await live.waitFor((m) => Boolean(m.toolResponse));
    expect(toolReply.toolResponse?.functionResponses[0]).toMatchObject({ id: "t1", response: { ok: true, total: 320 } });

    live.sendAudio(Buffer.from([1, 2, 3, 4]));
    live.sendOutputTranscript("تلتمية وعشرين");
    live.sendTurnComplete();
    await until(() => app.audio.length > 0);
    await until(() => app.messages.some((m) => m.type === "caption" && m.role === "assistant"));

    app.send({ type: "end" });
    const ended = await app.waitFor("ended");
    expect(ended.reason).toBe("user");
    expect(ended.summary?.done).toEqual(["سؤال عن النهارده"]);
    await until(() => rows.finals.length === 1);
    expect(rows.finals[0]).toMatchObject({ endReason: "user", memoryStatus: "pending", toolCalls: 1, failed: false });
    expect(transcripts.get(p.callId)).toEqual([
      { role: "user", text: "صرفت كام النهارده" },
      { role: "assistant", text: "تلتمية وعشرين" },
    ]);
    expect(states.has(p.callId)).toBe(false);
  });

  it("stays on thinking from a tool call until the answer is spoken", async () => {
    const { app, live } = await startCall();
    await live.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[greet]");
    const states = () => app.messages.flatMap((m) => (m.type === "state" ? [m.state] : []));
    const before = states().length;
    app.send({ type: "text", text: "صرفت كام؟" });
    live.sendToolCall([{ id: "t9", name: "money_query", args: {} }]);
    // The model's turn ends with the call; that is not the call listening again.
    live.sendTurnComplete();
    await live.waitFor((m) => Boolean(m.toolResponse));
    live.sendAudio(Buffer.from([1, 2]));
    live.sendTurnComplete();
    await until(() => states().slice(before).includes("listening") || undefined);
    expect(states().slice(before)).toEqual(["thinking", "speaking", "listening"]);
    app.send({ type: "end" });
    await app.waitFor("ended");
  });

  it("refuses a ticket used twice", async () => {
    const p = payload();
    tickets.set("tk_once_only_0001", p);
    const first = await AppClient.connect(url);
    first.send({ type: "hello", v: 2, ticket: "tk_once_only_0001", codecs: ["pcm16"], client: "web" });
    await first.waitFor("ready");
    const second = await AppClient.connect(url);
    second.send({ type: "hello", v: 2, ticket: "tk_once_only_0001", codecs: ["pcm16"], client: "web" });
    expect((await second.waitFor("error")).code).toBe("ticket");
    first.send({ type: "end" });
    await first.waitFor("ended");
  });

  it("keeps a dropped call and resumes it on the provider's handle", async () => {
    const { app, live, ready } = await startCall();
    live.sendResumption("handle-42");
    await until(() => states.get(ready.callId)?.handle === "handle-42" || undefined, 1_500).catch(() => undefined);
    // The handle is saved with the state when the app drops.
    app.ws.close();
    await until(() => states.get(ready.callId)?.handle === "handle-42");
    await until(() => rows.checkpoints.some((c) => c.status === "reconnecting"));

    const resumedSession = fake.nextSession();
    const again = await AppClient.connect(url);
    again.send({ type: "hello", v: 2, resume: { callId: ready.callId, token: ready.resumeToken }, codecs: ["pcm16"], client: "android" });
    const readyAgain = await again.waitFor("ready");
    expect(readyAgain).toMatchObject({ callId: ready.callId, resumed: true });
    expect(readyAgain.resumeToken).not.toBe(ready.resumeToken);
    const next = await resumedSession;
    expect(next.setup.sessionResumption).toEqual({ handle: "handle-42" });
    await next.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[continue]");

    again.send({ type: "end" });
    await again.waitFor("ended");
    expect(rows.finals[0]).toMatchObject({ endReason: "user", reconnects: 1 });
  });

  it("refuses a resume with the wrong token", async () => {
    const { app, ready } = await startCall();
    app.ws.close();
    await until(() => states.has(ready.callId));
    const intruder = await AppClient.connect(url);
    intruder.send({ type: "hello", v: 2, resume: { callId: ready.callId, token: "rt_not_the_right_token" }, codecs: ["pcm16"], client: "web" });
    expect((await intruder.waitFor("error")).code).toBe("ticket");
  });

  it("lets go of a socket that went silent, and keeps the call for the app to come back", async () => {
    silenceMs = 300;
    const { app, ready } = await startCall();
    await until(() => app.closed);
    await until(() => rows.checkpoints.some((c) => c.status === "reconnecting"));
    expect(states.has(ready.callId)).toBe(true);
    expect(rows.finals).toHaveLength(0);
  });

  it("ends a dropped call for the network when nobody comes back", async () => {
    graceMs = 300;
    const { app } = await startCall();
    app.ws.close();
    await until(() => rows.finals.length === 1);
    expect(rows.finals[0].endReason).toBe("network");
  });

  it("ends the call at its time limit", async () => {
    const { app } = await startCall(payload({ maxSeconds: 1 }));
    const ended = await app.waitFor("ended", 5_000);
    expect(ended.reason).toBe("time_limit");
    expect(rows.finals[0].billedSeconds).toBeGreaterThanOrEqual(1);
  });
  it("lets the assistant finish its sentence when the time runs out mid-word", async () => {
    const { app, live } = await startCall(payload({ maxSeconds: 1 }));
    await live.waitFor((m) => Boolean(m.clientContent));
    // Speaking when the limit passes: no turn_complete yet.
    live.sendAudio(Buffer.alloc(480));
    live.sendOutputTranscript("يعني الخلاصة إن");
    await new Promise((resolve) => setTimeout(resolve, 1_600));
    expect(app.messages.some((m) => m.type === "ended")).toBe(false);
    live.sendTurnComplete();
    const ended = await app.waitFor("ended", 5_000);
    expect(ended.reason).toBe("time_limit");
  });

  describe("renewing the provider session (decision 0075)", () => {
    function renewingBrain(waiting = () => false): CallBrain {
      return {
        ...fakeBrain(),
        refreshInstruction: async () => "انت سمارت، محدثة",
        callSoFar: () => "\n\nREAD EARLIER IN THIS CALL: [f1] المصروف",
        awaitingConfirmation: waiting,
      };
    }

    async function talkOnce(live: Awaited<ReturnType<typeof startCall>>["live"], audioTokens: number) {
      live.sendInputTranscript("صرفت كام النهارده");
      live.sendAudio(Buffer.from([1, 2]));
      live.sendOutputTranscript("تلتمية وعشرين");
      live.sendTurnComplete();
      live.sendUsage({ prompt: { text: 5_000, audio: audioTokens }, response: { audio: 200 } });
    }

    it("moves a quiet call to a fresh session carrying its last lines and figures as text", async () => {
      makeBrain = () => renewingBrain();
      const { app, live, ready } = await startCall(payload({ model: "gemini-4-live", thinkingLevel: "minimal", contextRenewalAudioTokens: 1_500 }));
      await live.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[greet]");
      const fresh = fake.nextSession();
      await talkOnce(live, 2_000);
      const next = await fresh;
      expect(JSON.stringify(next.setup)).toContain("READ EARLIER IN THIS CALL");
      expect(next.setup.sessionResumption).toEqual({});
      const history = await next.waitFor((m) => Boolean(m.clientContent));
      expect(history.clientContent).toEqual({
        turns: [{ role: "user", parts: [{ text: "صرفت كام النهارده" }] }, { role: "model", parts: [{ text: "تلتمية وعشرين" }] }],
        turnComplete: false,
      });
      await until(() => (states.get(ready.callId)?.context?.renewals === 1 ? true : undefined), 2_000);
      // The user's next words go to the fresh session; nothing was said to the app about it.
      app.ws.send(Buffer.alloc(640), { binary: true });
      await next.waitFor((m) => Boolean(m.realtimeInput?.audio));
      expect(app.messages.some((m) => m.type === "error")).toBe(false);
      app.send({ type: "end" });
      await app.waitFor("ended");
    });

    it("never renews while a draft waits for the user's yes, nor below the setting", async () => {
      makeBrain = () => renewingBrain(() => true);
      const waiting = await startCall(payload({ model: "gemini-4-live", thinkingLevel: "minimal", contextRenewalAudioTokens: 1_500 }));
      await waiting.live.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[greet]");
      await talkOnce(waiting.live, 5_000);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(fake.connections).toHaveLength(1);
      waiting.app.send({ type: "end" });
      await waiting.app.waitFor("ended");

      makeBrain = () => renewingBrain();
      const low = await startCall(payload({ model: "gemini-4-live", thinkingLevel: "minimal", contextRenewalAudioTokens: 1_500 }));
      await low.live.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[greet]");
      await talkOnce(low.live, 1_000);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(fake.connections).toHaveLength(2);
      low.app.send({ type: "end" });
      await low.app.waitFor("ended");
    });

    it("is off when the setting is not given", async () => {
      makeBrain = () => renewingBrain();
      const { app, live } = await startCall(payload({ model: "gemini-4-live", thinkingLevel: "minimal" }));
      await live.waitFor((m) => m.clientContent?.turns?.[0]?.parts?.[0]?.text === "[greet]");
      await talkOnce(live, 50_000);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(fake.connections).toHaveLength(1);
      app.send({ type: "end" });
      await app.waitFor("ended");
    });
  });
});
