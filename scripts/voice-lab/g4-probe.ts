/**
 * Phase 0 lab for the voice call on `gemini-4-live`: what the model accepts and how it behaves, measured with the
 * project's own keys (the admin's `ai_api_key`, `_2`, `_3`). Typed turns only; no user data, no key ever printed.
 *
 *   npx tsx scripts/voice-lab/g4-probe.ts [--model gemini-4-live] [--runs 8] [--out <dir>]
 *
 * Writes `results.json` and `summary.md` under `--out` (default `.agents/designs/2026-12-10-voice-v3/lab/<time>`).
 */
import * as dotenv from "dotenv";
import WebSocket from "ws";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

dotenv.config();

const URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const MODEL = arg("model", "gemini-4-live");
const RUNS = Number(arg("runs", "8"));
const ONLY = new Set(arg("only", "setup,voices,greeting,tools,context,concurrency").split(","));
const VOICE = arg("voice", "Kore");
const LANG = arg("lang", "");
const OUT = arg("out", join(".agents", "designs", "2026-12-10-voice-v3", "lab", new Date().toISOString().replace(/[:.]/g, "-")));

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw provider frames of every shape
type Json = Record<string, any>;
interface Stamped {
  t: number;
  msg: Json;
}

const SYSTEM = `You are Smart (سمارت), the voice of SmartSpend, a money app in Egypt, on a live call.
RESPOND IN EGYPTIAN ARABIC (Cairene, everyday speech). YOU MUST RESPOND UNMISTAKABLY IN EGYPTIAN ARABIC.
Answer in one or two short sentences. Every amount about the user comes from a tool result; never invent one.
Tools: money_query for any figure in the user's records. Before calling it say one very short line.`;

const MONEY_QUERY = {
  name: "money_query",
  description: "Any figure from the user's records (spending, income, balances). One call per question.",
  parameters: {
    type: "OBJECT",
    properties: { question: { type: "STRING", description: "The user's question with every detail they gave" } },
    required: ["question"],
  },
};

interface SetupOptions {
  thinking?: "MINIMAL" | "LOW" | "MEDIUM" | "HIGH" | null;
  languageCode?: string;
  tools?: boolean;
  behavior?: "NON_BLOCKING" | "BLOCKING";
  vocabulary?: string[];
  system?: string;
}

function setupMessage(o: SetupOptions): Json {
  const generationConfig: Json = {
    responseModalities: ["AUDIO"],
    speechConfig: {
      voiceConfig: { prebuiltVoiceConfig: { voiceName: VOICE } },
      ...((o.languageCode ?? LANG) ? { languageCode: o.languageCode ?? LANG } : {}),
    },
  };
  if (o.thinking) generationConfig.thinkingConfig = { thinkingLevel: o.thinking };
  return {
    setup: {
      model: `models/${MODEL}`,
      generationConfig,
      systemInstruction: { parts: [{ text: o.system ?? SYSTEM }] },
      inputAudioTranscription: o.vocabulary ? { customVocabulary: o.vocabulary } : {},
      outputAudioTranscription: {},
      realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 600 } },
      sessionResumption: {},
      contextWindowCompression: { triggerTokens: "16000", slidingWindow: { targetTokens: "8000" } },
      ...(o.tools ? { tools: [{ functionDeclarations: [{ ...MONEY_QUERY, behavior: o.behavior ?? "NON_BLOCKING" }] }] } : {}),
    },
  };
}

class Session {
  readonly log: Stamped[] = [];
  closed: { code: number; reason: string } | null = null;
  private ws: WebSocket;
  t0 = Date.now();
  private waiters: Array<() => void> = [];
  audioBytes = 0;
  outText = "";
  inText = "";

  constructor(key: string) {
    this.ws = new WebSocket(URL, { headers: { "x-goog-api-key": key } });
    this.ws.on("message", (data) => {
      let msg: Json;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      const sc = msg.serverContent ?? {};
      for (const part of sc.modelTurn?.parts ?? []) {
        if (part.inlineData?.data) this.audioBytes += Buffer.from(part.inlineData.data, "base64").length;
      }
      if (sc.outputTranscription?.text) this.outText += sc.outputTranscription.text;
      if (sc.inputTranscription?.text) this.inText += sc.inputTranscription.text;
      // Audio payloads are large: keep their size, not their bytes.
      const slim = JSON.parse(JSON.stringify(msg, (k, v) => (k === "data" && typeof v === "string" ? `<${v.length} b64>` : v)));
      this.log.push({ t: Date.now() - this.t0, msg: slim });
      this.wake();
    });
    this.ws.on("close", (code, reason) => {
      this.closed = { code, reason: reason.toString().slice(0, 300) };
      this.wake();
    });
    this.ws.on("error", () => this.wake());
  }

  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const fn of w) fn();
  }

  async open(): Promise<void> {
    if (this.ws.readyState === WebSocket.OPEN) return;
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", (e) => reject(e));
      this.ws.once("close", () => resolve());
    });
  }

  mark(): number {
    this.t0 = Date.now();
    this.log.length = 0;
    this.audioBytes = 0;
    this.outText = "";
    this.inText = "";
    return this.t0;
  }

  send(msg: Json) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  async waitFor(pred: (m: Json) => boolean, timeoutMs: number): Promise<Stamped | null> {
    const deadline = Date.now() + timeoutMs;
    let seen = 0;
    for (;;) {
      for (; seen < this.log.length; seen++) if (pred(this.log[seen].msg)) return this.log[seen];
      if (this.closed || Date.now() > deadline) return null;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(1, deadline - Date.now()));
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  first(pred: (m: Json) => boolean): Stamped | undefined {
    return this.log.find((s) => pred(s.msg));
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

const isSetupComplete = (m: Json) => "setupComplete" in m;
const hasAudio = (m: Json) => (m.serverContent?.modelTurn?.parts ?? []).some((p: Json) => p.inlineData?.data);
const isTurnComplete = (m: Json) => m.serverContent?.turnComplete === true;
const isToolCall = (m: Json) => Boolean(m.toolCall?.functionCalls?.length);
const isIdle = (m: Json) => m.serverContent?.interactionStatus === "IDLE";

async function startSession(key: string, o: SetupOptions): Promise<{ s: Session; setupMs: number | null; error?: string }> {
  const s = new Session(key);
  const t = Date.now();
  try {
    await s.open();
  } catch (e) {
    return { s, setupMs: null, error: `open: ${(e as Error).message.slice(0, 200)}` };
  }
  s.send(setupMessage(o));
  const ok = await s.waitFor(isSetupComplete, 10_000);
  if (!ok) return { s, setupMs: null, error: s.closed ? `closed ${s.closed.code}: ${s.closed.reason}` : "no setupComplete in 10 s" };
  return { s, setupMs: Date.now() - t };
}

function userText(s: Session, text: string, via: "client" | "realtime") {
  if (via === "client") s.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } });
  else s.send({ realtimeInput: { text } });
}

async function waitDone(s: Session, thinking: boolean, ms: number) {
  return s.waitFor((m) => (thinking ? isIdle(m) : isTurnComplete(m)), ms);
}

const results: Json = { model: MODEL, at: new Date().toISOString(), probes: {} };

async function probeSetupVariants(key: string) {
  const variants: Array<[string, SetupOptions]> = [
    ["plain", {}],
    ["minimal_explicit", { thinking: "MINIMAL" }],
    ["low", { thinking: "LOW" }],
    ["lang_ar", { languageCode: "ar" }],
    ["lang_ar_EG", { languageCode: "ar-EG" }],
    ["lang_ar_XA", { languageCode: "ar-XA" }],
    ["vocabulary", { vocabulary: ["جمعية", "فودافون كاش", "إنستاباي", "تمنمية", "ربعمية"] }],
    ["tools_blocking_minimal", { tools: true, behavior: "BLOCKING" }],
    ["tools_blocking_low", { tools: true, behavior: "BLOCKING", thinking: "LOW" }],
  ];
  const out: Json = {};
  for (const [name, o] of variants) {
    const { s, setupMs, error } = await startSession(key, o);
    out[name] = setupMs !== null ? { ok: true, setupMs } : { ok: false, error };
    s.close();
  }
  results.probes.setup = out;
}

async function probeGreeting(key: string, via: "client" | "realtime", thinking: SetupOptions["thinking"]) {
  const { s, error } = await startSession(key, { thinking });
  if (error) return { error };
  s.mark();
  userText(s, "(ملاحظة من التطبيق: المكالمة بدأت. رحّب بتحية قصيرة واسأل محتاج إيه.)", via);
  const done = await waitDone(s, Boolean(thinking && thinking !== "MINIMAL"), 20_000);
  const firstAudio = s.first(hasAudio)?.t ?? null;
  const out = { firstAudioMs: firstAudio, doneMs: done?.t ?? null, said: s.outText.slice(0, 200), audioBytes: s.audioBytes, closed: s.closed };
  s.close();
  return out;
}

/** One tool round: question → toolCall → answer after `toolDelayMs` → spoken answer. */
async function toolRound(
  key: string,
  o: SetupOptions,
  schedulingPlacement: "inside" | "beside" | "none",
  toolDelayMs = 300,
  mode: { holdUntilIdle?: boolean; scheduling?: string } = {},
): Promise<Json> {
  const { s, error } = await startSession(key, { ...o, tools: true });
  if (error) return { error };
  const thinking = Boolean(o.thinking && o.thinking !== "MINIMAL");
  s.mark();
  userText(s, "أنا صرفت كام على الأكل الشهر ده؟", "client");
  const call = await s.waitFor(isToolCall, 30_000);
  if (!call) {
    const out = { toolCalled: false, said: s.outText.slice(0, 200), closed: s.closed, lastMs: s.log.at(-1)?.t ?? null };
    s.close();
    return out;
  }
  const fc = call.msg.toolCall.functionCalls[0];
  const fillerAudioBeforeTool = s.log.some((x) => x.t <= call.t && hasAudio(x.msg));
  await new Promise((r) => setTimeout(r, toolDelayMs));
  // Hold the answer until the filler line ends (what a server can do for WHEN_IDLE itself).
  if (mode.holdUntilIdle) await s.waitFor((m) => isTurnComplete(m) && (s.log.find((x) => x.msg === m)?.t ?? 0) > call.t, 8_000);
  const responseT = Date.now() - s.t0;
  const payload = { result: "ok", total_egp: 2450, say: "ألفين ربعمية وخمسين جنيه", period: "الشهر ده لحد النهارده" };
  const fr: Json = { id: fc.id, name: fc.name, response: payload };
  if (schedulingPlacement === "inside") fr.response = { ...payload, scheduling: mode.scheduling ?? "WHEN_IDLE" };
  if (schedulingPlacement === "beside") fr.scheduling = "WHEN_IDLE";
  s.send({ toolResponse: { functionResponses: [fr] } });
  const answerStart = s.log.length;
  // The filler said before the tool may finish after the answer was sent: wait for audio that starts after the
  // response, then for the end of that utterance (or IDLE for the thinking model).
  const answerAudio = await s.waitFor((m) => hasAudio(m) && s.log.indexOf(s.log.find((x) => x.msg === m)!) >= answerStart, 20_000);
  const done = answerAudio
    ? await s.waitFor((m) => (thinking ? isIdle(m) : isTurnComplete(m)) && (s.log.find((x) => x.msg === m)?.t ?? 0) >= answerAudio.t, 20_000)
    : null;
  const out = {
    toolCalled: true,
    toolCallMs: call.t,
    args: fc.args,
    fillerAudioBeforeTool,
    answerFirstAudioAfterResponseMs: answerAudio ? answerAudio.t - responseT : null,
    doneMs: done?.t ?? null,
    saidNumber: /2450|٢٤٥٠|ألفين|الفين/.test(s.outText),
    said: s.outText.slice(0, 240),
    closed: s.closed,
    usage: s.log.filter((x) => x.msg.usageMetadata).map((x) => x.msg.usageMetadata),
  };
  s.close();
  return out;
}

async function probeContextUpdate(key: string) {
  const plain = `You are Smart (سمارت), the voice of SmartSpend, a money app in Egypt, on a live call. RESPOND IN EGYPTIAN ARABIC. Answer in one or two short sentences.`;
  const { s, error } = await startSession(key, { system: plain });
  if (error) return { error };
  s.mark();
  userText(s, "أهلاً", "client");
  await waitDone(s, false, 20_000);
  s.send({
    contextUpdate: {
      systemInstruction: { parts: [{ text: `${plain}\nCALL FACTS (answer from these directly): the user's first name is حمدي. Today's spending so far: 320 EGP.` }] },
    },
  });
  await new Promise((r) => setTimeout(r, 800));
  const ackOrError = s.log.slice(-3).map((x) => Object.keys(x.msg));
  s.mark();
  userText(s, "إنت عارف اسمي إيه؟ وصرفت كام النهارده؟", "client");
  await waitDone(s, false, 20_000);
  const out = { closed: s.closed, after: ackOrError, said: s.outText.slice(0, 240), usedName: /حمدي/.test(s.outText), usedNumber: /320|تلتمية وعشرين|تلاتمية وعشرين/.test(s.outText) };
  s.close();
  return out;
}

async function probeConcurrency(key: string, n: number) {
  const opened = await Promise.all(Array.from({ length: n }, () => startSession(key, {})));
  const ok = opened.filter((o) => !o.error);
  // Make every open session work at the same time.
  await Promise.all(
    ok.map(async ({ s }) => {
      s.mark();
      userText(s, "قولّي جملة واحدة عن التوفير.", "client");
      await waitDone(s, false, 25_000);
    }),
  );
  const out = {
    asked: n,
    opened: ok.length,
    errors: opened.filter((o) => o.error).map((o) => o.error),
    answered: ok.filter(({ s }) => s.audioBytes > 0).length,
    closedDuring: ok.filter(({ s }) => s.closed).map(({ s }) => s.closed),
  };
  for (const { s } of opened) s.close();
  return out;
}

async function probeVoices(key: string) {
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/voices?type=prebuilt&pageSize=1000", {
      headers: { "x-goog-api-key": key },
    });
    const text = await res.text();
    let body: Json = {};
    try {
      body = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    const voices: Json[] = body.voices ?? [];
    const arabic = voices.filter((v) => JSON.stringify(v).match(/\bar(-[A-Z]{2})?\b|arab/i));
    return { status: res.status, count: voices.length, sampleKeys: voices[0] ? Object.keys(voices[0]) : [], arabicCount: arabic.length, arabicSample: arabic.slice(0, 40), raw: voices.length ? undefined : text.slice(0, 300) };
  } catch (e) {
    return { error: (e as Error).message };
  }
}

function pct(values: number[], p: number): number | null {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  return v[Math.min(v.length - 1, Math.floor((p / 100) * v.length))];
}

async function main() {
  const { getSystemSettings } = await import("../../api/lib/settings-cache");
  const settings = await getSystemSettings();
  const keys = [settings.ai_api_key || process.env.GEMINI_API_KEY || "", settings.ai_api_key_2 || "", settings.ai_api_key_3 || ""].filter(Boolean);
  results.keys = keys.length;
  mkdirSync(OUT, { recursive: true });
  const save = () => writeFileSync(join(OUT, "results.json"), JSON.stringify(results, null, 2));
  const k = (i: number) => keys[i % keys.length];

  console.log(`[lab] ${MODEL}: ${keys.length} keys, ${RUNS} runs per arm → ${OUT}`);
  if (ONLY.has("setup")) {
    await probeSetupVariants(k(0));
    save();
    console.log("[lab] setup variants", JSON.stringify(results.probes.setup));
  }

  if (ONLY.has("voices")) {
    results.probes.voices = await probeVoices(k(0));
    save();
  }

  if (ONLY.has("greeting")) results.probes.greeting = {
    minimal_client: await probeGreeting(k(1), "client", null),
    minimal_realtime: await probeGreeting(k(1), "realtime", null),
    low_client: await probeGreeting(k(1), "client", "LOW"),
  };
  save();
  if (ONLY.has("greeting")) console.log("[lab] greeting", JSON.stringify(results.probes.greeting).slice(0, 600));

  const arms: Array<[string, SetupOptions, "inside" | "beside" | "none", { holdUntilIdle?: boolean; scheduling?: string }?]> = [
    ["minimal_hold_until_idle", {}, "inside", { holdUntilIdle: true }],
    ["minimal_interrupt", {}, "inside", { scheduling: "INTERRUPT" }],
    ["minimal_silent_then_idle", {}, "none", { holdUntilIdle: true }],
    ...(args.includes("--with-low") ? ([["low_none", { thinking: "LOW" }, "none"]] as Array<[string, SetupOptions, "none"]>) : []),
  ];
  results.probes.tools = {};
  for (const [name, o, placement, mode] of ONLY.has("tools") ? arms : []) {
    const runs: Json[] = [];
    for (let i = 0; i < RUNS; i++) {
      runs.push(await toolRound(k(i), o, placement, 300, mode ?? {}));
      save();
    }
    const called = runs.filter((r) => r.toolCalled);
    results.probes.tools[name] = {
      runs,
      called: called.length,
      spokeNumber: called.filter((r) => r.saidNumber).length,
      toolCallP50: pct(called.map((r) => r.toolCallMs), 50),
      toolCallP90: pct(called.map((r) => r.toolCallMs), 90),
      doneP50: pct(called.map((r) => r.doneMs ?? NaN), 50),
      errors: runs.filter((r) => r.error || r.closed).map((r) => r.error ?? r.closed),
    };
    console.log(`[lab] ${name}: called ${called.length}/${RUNS}, number ${results.probes.tools[name].spokeNumber}`);
  }
  save();

  if (ONLY.has("context")) {
    results.probes.contextUpdate = await probeContextUpdate(k(2));
    save();
    console.log("[lab] contextUpdate", JSON.stringify(results.probes.contextUpdate).slice(0, 400));
  }

  results.probes.concurrency = {};
  for (let i = 0; ONLY.has("concurrency") && i < keys.length; i++) {
    results.probes.concurrency[`key${i + 1}`] = await probeConcurrency(keys[i], 4);
    save();
  }
  console.log("[lab] concurrency", JSON.stringify(results.probes.concurrency));
  save();
  process.exit(0);
}

main().catch((e) => {
  console.error("[lab] failed", e instanceof Error ? e.message : e);
  process.exit(1);
});
