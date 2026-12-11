import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeGeminiLive, type LiveClientMessage } from "../../../../tests/helpers/fake-gemini-live";
import { GeminiLiveEngine, buildLiveSetup, isQuotaRefusal, readLiveUsage, sessionThinks } from "./gemini-live";
import type { EngineEvent, EngineSetup } from "./types";

const setup: EngineSetup = {
  model: "gemini-3.8-live",
  voiceName: "Kore",
  systemInstruction: "انت سمارت",
  tools: [{ name: "money_query", description: "numbers", parameters: { type: "object", properties: {} } }],
  compression: { triggerTokens: 16_000, targetTokens: 8_000 },
};

function collect(engine: GeminiLiveEngine): EngineEvent[] {
  const events: EngineEvent[] = [];
  engine.onEvent((event) => events.push(event));
  return events;
}

async function until<T>(read: () => T | undefined, timeoutMs = 3_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (value !== undefined) return value;
    if (Date.now() - started > timeoutMs) throw new Error("until_timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("buildLiveSetup", () => {
  it("asks for transcripts, resumption, a context window and non-blocking tools", () => {
    const message = buildLiveSetup(setup, null).setup as NonNullable<LiveClientMessage["setup"]>;
    expect(message.model).toBe("models/gemini-3.8-live");
    expect(message.inputAudioTranscription).toEqual({});
    expect(message.outputAudioTranscription).toEqual({});
    expect(message.sessionResumption).toEqual({});
    expect(message.realtimeInputConfig).toEqual({ automaticActivityDetection: { silenceDurationMs: 700, prefixPaddingMs: 200 } });
    expect(message.contextWindowCompression).toEqual({ triggerTokens: "16000", slidingWindow: { targetTokens: "8000" } });
    expect(message.tools?.[0].functionDeclarations[0].behavior).toBe("NON_BLOCKING");
    expect(message.generationConfig?.thinkingConfig).toBeUndefined();
  });

  it("puts the thinking level in generationConfig only for the thinking model, and resumes a handle", () => {
    const message = buildLiveSetup({ ...setup, model: "gemini-3.8-live-extended-thinking", thinkingLevel: "medium" }, "h1")
      .setup as NonNullable<LiveClientMessage["setup"]>;
    expect(message.generationConfig?.thinkingConfig).toEqual({ thinkingLevel: "MEDIUM" });
    expect(message.sessionResumption).toEqual({ handle: "h1" });
  });

  it("asks for history in client content only for a fresh session that has some", () => {
    const history = [{ role: "user" as const, text: "معايا ستة آلاف" }];
    expect((buildLiveSetup({ ...setup, history }, null).setup as Record<string, unknown>).historyConfig)
      .toEqual({ initialHistoryInClientContent: true });
    expect((buildLiveSetup({ ...setup, history }, "h1").setup as Record<string, unknown>).historyConfig).toBeUndefined();
    expect((buildLiveSetup(setup, null).setup as Record<string, unknown>).historyConfig).toBeUndefined();
  });
});
describe("buildLiveSetup on gemini-4-live", () => {
  const g4 = { ...setup, model: "gemini-4-live", languageCode: "ar-EG", vocabulary: ["جمعية", "إنستاباي"], silenceMs: 600 };
  it("sends the session's thinking level, the Egyptian speech language and the words to expect", () => {
    const message = (buildLiveSetup(g4, null) as { setup: Record<string, Record<string, Record<string, unknown>>> }).setup;
    expect(message.generationConfig.thinkingConfig).toEqual({ thinkingLevel: "MINIMAL" });
    expect(message.generationConfig.speechConfig.languageCode).toBe("ar-EG");
    expect(message.inputAudioTranscription).toEqual({ customVocabulary: ["جمعية", "إنستاباي"] });
    expect(message.realtimeInputConfig.automaticActivityDetection.silenceDurationMs).toBe(600);
    // History is sent as ordinary turns on gemini-4-live, not through the 3.8 flag.
    expect((buildLiveSetup({ ...g4, history: [{ role: "user", text: "أهلا" }] }, null) as { setup: Record<string, unknown> }).setup.historyConfig).toBeUndefined();
  });

  it("thinks only above MINIMAL", () => {
    expect(sessionThinks({ model: "gemini-4-live", thinkingLevel: "minimal" })).toBe(false);
    expect(sessionThinks({ model: "gemini-4-live", thinkingLevel: "low" })).toBe(true);
    expect(sessionThinks({ model: "gemini-3.8-live-extended-thinking" })).toBe(true);
  });
});


describe("readLiveUsage", () => {
  it("splits tokens by direction and modality", () => {
    expect(readLiveUsage({
      usageMetadata: {
        promptTokenCount: 1300, responseTokenCount: 240, thoughtsTokenCount: 70,
        promptTokensDetails: [{ modality: "TEXT", tokenCount: 900 }, { modality: "AUDIO", tokenCount: 400 }],
        responseTokensDetails: [{ modality: "AUDIO", tokenCount: 240 }],
      },
    })).toEqual({ input: { text: 900, audio: 400 }, output: { audio: 240 }, thoughts: 70, promptTotal: 1300, responseTotal: 240 });
    expect(readLiveUsage({})).toBeNull();
  });
});

describe("GeminiLiveEngine against a fake Live API", () => {
  let fake: FakeGeminiLive;
  let engine: GeminiLiveEngine;

  beforeEach(async () => {
    fake = await FakeGeminiLive.start({ rejectKeys: ["bad-key"] });
  });

  afterEach(async () => {
    engine?.close();
    await fake.stop();
  });

  it("sends the key in a header, streams audio both ways and reports the turn", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const events = collect(engine);
    const session = fake.nextSession();
    await engine.connect(setup);
    const live = await session;
    expect(live.apiKey).toBe("good-key");

    engine.sendAudio(Buffer.from([1, 2, 3, 4]));
    engine.endOfSpeech();
    engine.sendText("صرفت كام؟");
    const audioIn = await live.waitFor((m) => Boolean(m.realtimeInput?.audio));
    expect(audioIn.realtimeInput?.audio).toEqual({ mimeType: "audio/pcm;rate=16000", data: Buffer.from([1, 2, 3, 4]).toString("base64") });
    await live.waitFor((m) => m.realtimeInput?.audioStreamEnd === true);
    const text = await live.waitFor((m) => Boolean(m.clientContent));
    expect(text.clientContent).toEqual({ turns: [{ role: "user", parts: [{ text: "صرفت كام؟" }] }], turnComplete: true });

    live.sendInputTranscript("صرفت كام");
    live.sendAudio(Buffer.from([9, 9]));
    live.sendOutputTranscript("تلتمية وعشرين");
    live.sendTurnComplete();
    await until(() => events.find((e) => e.type === "idle"));

    expect(events.map((e) => e.type)).toEqual(["ready", "input_transcript", "audio", "output_transcript", "turn_complete", "idle"]);
    const audio = events.find((e) => e.type === "audio") as Extract<EngineEvent, { type: "audio" }>;
    expect([...audio.pcm]).toEqual([9, 9]);
    expect(audio.sampleRate).toBe(24_000);
  });

  it("falls back to the second key when the first cannot open a session", async () => {
    const failures: number[] = [];
    engine = new GeminiLiveEngine({ apiKeys: ["bad-key", "good-key"], url: fake.url, onKeyFailure: (index) => failures.push(index) });
    const session = fake.nextSession();
    await engine.connect(setup);
    expect((await session).apiKey).toBe("good-key");
    expect(failures).toEqual([0]);
  });

  it("sends a fresh session the call's history before anything else, as roles and text", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const session = fake.nextSession();
    await engine.connect({ ...setup, history: [{ role: "user", text: "معايا ستة آلاف" }, { role: "model", text: "تمام" }] });
    const live = await session;
    const first = await live.waitFor((m) => Boolean(m.clientContent));
    expect(first.clientContent).toEqual({
      turns: [{ role: "user", parts: [{ text: "معايا ستة آلاف" }] }, { role: "model", parts: [{ text: "تمام" }] }],
      turnComplete: true,
    });
  });

  it("never tries another key after a quota refusal: limits are per project", async () => {
    const quota = await FakeGeminiLive.start({ quotaKeys: ["quota-key"] });
    const failures: number[] = [];
    engine = new GeminiLiveEngine({ apiKeys: ["quota-key", "good-key"], url: quota.url, onKeyFailure: (index) => failures.push(index) });
    await expect(engine.connect(setup)).rejects.toThrow("provider_quota");
    expect(failures).toEqual([0]);
    expect(quota.connections.map((connection) => connection.apiKey)).toEqual(["quota-key"]);
    await quota.stop();
  });

  it("calls only an explicit quota or rate refusal quota", () => {
    expect(isQuotaRefusal("You exceeded your current quota, please check your plan and billing details.")).toBe(true);
    expect(isQuotaRefusal('{"code":429,"status":"RESOURCE_EXHAUSTED"}')).toBe(true);
    expect(isQuotaRefusal("Internal error encountered.")).toBe(false);
    expect(isQuotaRefusal("")).toBe(false);
  });

  it("answers tool calls with a scheduling hint", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const events = collect(engine);
    const session = fake.nextSession();
    await engine.connect(setup);
    const live = await session;

    live.sendToolCall([{ id: "c1", name: "money_query", args: { metric: "total" } }]);
    const call = await until(() => events.find((e) => e.type === "tool_calls")) as Extract<EngineEvent, { type: "tool_calls" }>;
    expect(call.calls).toEqual([{ id: "c1", name: "money_query", args: { metric: "total" } }]);

    engine.sendToolResults([{ id: "c1", name: "money_query", response: { ok: true } }]);
    const reply = await live.waitFor((m) => Boolean(m.toolResponse));
    expect(reply.toolResponse?.functionResponses).toEqual([{ id: "c1", name: "money_query", response: { ok: true, scheduling: "WHEN_IDLE" } }]);
  });

  it("moves to a new connection on GoAway, resuming the latest handle", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const events = collect(engine);
    const first = fake.nextSession();
    await engine.connect(setup);
    const live = await first;

    live.sendResumption("handle-7");
    await until(() => events.find((e) => e.type === "resumption"));
    const second = fake.nextSession();
    live.sendGoAway("10s");
    const next = await second;

    expect(next.setup.sessionResumption).toEqual({ handle: "handle-7" });
    await until(() => events.find((e) => e.type === "reconnected"));
    engine.sendAudio(Buffer.from([5, 6]));
    await next.waitFor((m) => Boolean(m.realtimeInput?.audio));
  });

  it("reconnects after an unexpected close, and reports closed when it has no handle", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const events = collect(engine);
    const first = fake.nextSession();
    await engine.connect(setup);
    const live = await first;

    live.close(1011);
    const closed = await until(() => events.find((e) => e.type === "closed")) as Extract<EngineEvent, { type: "closed" }>;
    expect(closed.resumable).toBe(false);
  });

  it("does not move on GoAway while a tool answer is owed on this connection", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const events = collect(engine);
    const first = fake.nextSession();
    await engine.connect(setup);
    const live = await first;
    live.sendResumption("handle-8");
    live.sendToolCall([{ id: "c2", name: "money_query" }]);
    await until(() => events.find((e) => e.type === "tool_calls"));

    live.sendGoAway("30s");
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(events.some((e) => e.type === "reconnecting")).toBe(false);

    const second = fake.nextSession();
    engine.sendToolResults([{ id: "c2", name: "money_query", response: { ok: true } }]);
    expect((await second).setup.sessionResumption).toEqual({ handle: "handle-8" });
  });
});

describe("GeminiLiveEngine.renew", () => {
  let fake: FakeGeminiLive;
  let engine: GeminiLiveEngine;
  const g4: EngineSetup = { ...setup, model: "gemini-4-live" };
  const next = {
    systemInstruction: "انت سمارت، وده اللي اتقرا في المكالمة",
    history: [{ role: "user" as const, text: "صرفت كام؟" }, { role: "model" as const, text: "تلتمية" }],
  };

  beforeEach(async () => {
    fake = await FakeGeminiLive.start();
  });

  afterEach(async () => {
    engine?.close();
    await fake.stop();
  });

  it("opens a fresh session with the call as text, then moves the call to it and closes the old one", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const events = collect(engine);
    const first = fake.nextSession();
    await engine.connect(g4);
    const old = await first;
    old.sendResumption("old-handle");
    await until(() => events.find((e) => e.type === "resumption"));

    const second = fake.nextSession();
    expect(await engine.renew(next, () => true)).toBe("renewed");
    const fresh = await second;
    // A fresh session: the old handle is not resumed, the new instruction is sent, and the history is context only.
    expect(fresh.setup.sessionResumption).toEqual({});
    expect(JSON.stringify(fresh.setup)).toContain("اللي اتقرا في المكالمة");
    const history = await fresh.waitFor((m) => Boolean(m.clientContent));
    expect(history.clientContent).toEqual({
      turns: [{ role: "user", parts: [{ text: "صرفت كام؟" }] }, { role: "model", parts: [{ text: "تلتمية" }] }],
      turnComplete: false,
    });
    await until(() => (old.socket.readyState === old.socket.CLOSED ? true : undefined));

    engine.sendAudio(Buffer.from([7, 7]));
    await fresh.waitFor((m) => Boolean(m.realtimeInput?.audio));
    expect(old.received.some((m) => m.realtimeInput?.audio)).toBe(false);
    // The swap itself is not a reconnect the call has to react to.
    expect(events.some((e) => e.type === "reconnecting" || e.type === "closed")).toBe(false);
  });

  it("keeps the live session when the call stops being quiet while the fresh one opens", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const first = fake.nextSession();
    await engine.connect(g4);
    const old = await first;
    const second = fake.nextSession();
    expect(await engine.renew(next, () => false)).toBe("skipped");
    const fresh = await second;
    await until(() => (fresh.socket.readyState === fresh.socket.CLOSED ? true : undefined));
    engine.sendAudio(Buffer.from([3]));
    await old.waitFor((m) => Boolean(m.realtimeInput?.audio));
  });

  it("does not renew while a tool answer is owed", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const events = collect(engine);
    const first = fake.nextSession();
    await engine.connect(g4);
    const old = await first;
    old.sendToolCall([{ id: "c9", name: "money_query" }]);
    await until(() => events.find((e) => e.type === "tool_calls"));
    expect(await engine.renew(next, () => true)).toBe("skipped");
    expect(fake.connections).toHaveLength(1);
  });

  it("ignores what the fresh session sends until it is swapped in", async () => {
    engine = new GeminiLiveEngine({ apiKeys: ["good-key"], url: fake.url });
    const events = collect(engine);
    const first = fake.nextSession();
    await engine.connect(g4);
    await first;
    const second = fake.nextSession();
    let swapAsked = false;
    const result = engine.renew(next, () => {
      swapAsked = true;
      return false;
    });
    const fresh = await second;
    fresh.sendOutputTranscript("مش المفروض يوصل");
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(await result).toBe("skipped");
    expect(swapAsked).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events.some((e) => e.type === "output_transcript")).toBe(false);
  });
});
