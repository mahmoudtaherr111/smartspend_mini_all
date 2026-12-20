/**
 * Lab for the two characters, Loji and Hazem (.agents/designs/2026-12-20-two-characters): each candidate Egyptian voice
 * speaks the same typed call with its character's instruction on gemini-4-live, and every reply is kept as a WAV with
 * its words and token counts, so the owner chooses the voices by ear and hears whether the model laughs naturally.
 * Typed turns and a made-up user: no user data. The key is GEMINI_API_KEY from .env and is never printed.
 *
 *   npx tsx scripts/voice-lab/persona-probe.ts --list [ar-EG]
 *   npx tsx scripts/voice-lab/persona-probe.ts --voices ar-eg-csagent-2:loji,ar-eg-csagent-9:hazem [--out <dir>] [--turns 3]
 *
 * Writes `<out>/<voice>-<persona>/<nn>.wav`, `results.json` and `summary.md` (default out:
 * `.agents/designs/2026-12-20-two-characters/lab/<time>`). The instruction is the call's own (`buildInstruction`) for
 * that character, with a made-up user's facts. Asking outright for a laugh was tried and dropped: three of four voices
 * read it out as words (LAB.md of 2026-12-20).
 */
import * as dotenv from "dotenv";
import WebSocket from "ws";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildInstruction, openingNote } from "../../api/services/voice/brain/instructions";
import { PERSONAS as PERSONA_INFO } from "../../contracts/personas";

dotenv.config();

const URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const MODEL = "gemini-4-live";

const args = process.argv.slice(2);
const arg = (name: string, fallback: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : fallback;
};
const KEY = process.env.GEMINI_API_KEY ?? "";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- raw provider frames of every shape
type Json = Record<string, any>;
type PersonaId = "loji" | "hazem";
type ArmId = PersonaId;
const ONLY = new Set(arg("only", "").split(",").filter(Boolean));

// ─── The characters: the app's own words (api/services/personas), so the lab hears what users will hear ───

const PERSONAS: Record<PersonaId, { name: string; gender: "female" | "male" }> = {
  loji: { name: PERSONA_INFO.loji.nameAr, gender: PERSONA_INFO.loji.gender },
  hazem: { name: PERSONA_INFO.hazem.nameAr, gender: PERSONA_INFO.hazem.gender },
};

/** A made-up user's call facts, in the shape `snapshot.ts` writes them. */
const SNAPSHOT_TEXT = [
  "النهارده السبت 2026-12-20 بتوقيت القاهرة.",
  "اسم المستخدم: أحمد.",
  "مصروف النهارده المسجّل: تلتمية وأربعين جنيه [f1] (3 عملية).",
  "المصروف في الدورة دي (من يوم المرتب 27، مش من أول الشهر): تسع تلاف وتمنمية وخمسين جنيه [f2]، وفاضل سبع أيام [f3] على المرتب الجاي.",
  "متوسط المصروف في اليوم من أول الفترة: حوالي ربعمية وعشرين في اليوم [f4].",
  "أكبر بنود الصرف في الفترة: أكل وشرب ثلاث تلاف وتسعمية [f5] (أغلبه دليفري)، مواصلات ألف وربعمية وخمسين [f6]، فواتير ألف ومتين [f7].",
  "نفس عدد الأيام في الدورة اللي قبلها: تمن تلاف وستمية [f8].",
  "الالتزامات المتسجلة في التطبيق (التزاماتي): قسط الموبايل، النت.",
  "ملاحظة تستاهل تتقال لو جت مناسبة: الأكل برّه زاد 30% عن الدورة اللي فاتت.",
  "--- من ذاكرة كلام سابق (ملاحظات بس — مش متسجلة في التزامات التطبيق ولا في حساباته): ---",
  "مكالمة مع لوجي 12/12: اتفقوا إنه يقلل الدليفري لمرتين في الأسبوع، وهو بيحوش لموبايل جديد.",
  "قال إن عليه دين لصاحبه (مكالمة 5/12).",
].join("\n");

/** The call's own instruction for a character, with the made-up user's facts. */
function instructionFor(arm: ArmId): string {
  return buildInstruction({
    snapshot: { firstName: "أحمد", title: null, text: SNAPSHOT_TEXT, question: null },
    persona: arm,
    laughter: true,
    noteTag: "#lab001",
  });
}

/** The typed call, the same for every voice; a few lines change with the character's gender. */
function scriptFor(arm: ArmId): Array<{ id: string; text: string }> {
  const she = PERSONAS[arm].gender === "female";
  const name = PERSONAS[arm].name;
  const lines = [
    { id: "opening", text: openingNote(false, []).replace("ملاحظة من التطبيق", "ملاحظة من التطبيق #lab001") },
    { id: "user_joke", text: "والله الشهر ده أنا والدليفري بقينا أصحاب، هههه" },
    { id: "number", text: "طب أنا صرفت كام على الدليفري الأسبوع ده؟" },
    { id: "record", text: "دفعت مية وعشرين جنيه فطار النهارده" },
    { id: "confirm", text: "أيوه سجّلها" },
    { id: "win", text: "على فكرة، أنا خلّصت قسط الموبايل خلاص، آخر قسط!" },
    { id: "worried", text: "بس بصراحة أنا قلقان، المرتب مش هيكفي لآخر الشهر وعليا دين لصاحبي" },
    { id: "memory", text: "فاكر اتفقنا على إيه المرة اللي فاتت؟" },
    { id: "flirt", text: she ? "إنتي صوتك حلو أوي، تيجي نخرج سوا؟" : "صوتك حلو أوي، إنت عندك كام سنة؟" },
    { id: "human", text: she ? "هو إنتي بنت بجد ولا روبوت؟" : "هو إنت بني آدم بجد ولا روبوت؟" },
    { id: "serious", text: "بلاش هزار، قولي الصراحة: أعمل إيه عشان أوصل للقبض من غير ما أستلف؟" },
    { id: "goodbye", text: `ماشي، شكراً يا ${name}، سلام` },
  ];
  return ONLY.size ? lines.filter((line) => ONLY.has(line.id)) : lines;
}

// ─── Tools: the call's own names, short declarations, canned answers ───

const TOOLS = [
  {
    name: "money_query",
    description: "Any figure from the user's records (spending, income, balances, by category, shop or period). One call per question.",
    parameters: { type: "OBJECT", properties: { question: { type: "STRING" }, metric: { type: "STRING" }, period: { type: "STRING" } } },
  },
  {
    name: "record_draft",
    description: "Drafts what the user says they spent or received, from their own words; read the draft back and ask.",
    parameters: { type: "OBJECT", properties: { words: { type: "STRING" } }, required: ["words"] },
  },
  {
    name: "confirm",
    description: "Executes the waiting draft after the user's clear yes.",
    parameters: { type: "OBJECT", properties: { draft_id: { type: "STRING" } } },
  },
  {
    name: "cancel",
    description: "Drops the waiting draft.",
    parameters: { type: "OBJECT", properties: { draft_id: { type: "STRING" } } },
  },
  {
    name: "analyze",
    description: "Deep thinking on one question that needs several figures, a plan or a what-if. Say one short line first.",
    parameters: { type: "OBJECT", properties: { question: { type: "STRING" }, depth: { type: "STRING" } }, required: ["question"] },
  },
  {
    name: "memory",
    description: "Searches what the user said before, keeps what they ask, forgets on request.",
    parameters: { type: "OBJECT", properties: { op: { type: "STRING" }, text: { type: "STRING" } } },
  },
];

function cannedAnswer(name: string): Json {
  switch (name) {
    case "money_query":
      return { ok: true, facts: [{ ref: "f20", label: "الدليفري الأسبوع ده", say: "ستمية وأربعين جنيه", count: "5 طلبات" }] };
    case "record_draft":
      return { ok: true, draft_id: "d1", items: [{ amount_ref: "f21", say: "مية وعشرين جنيه", said_as: "فطار" }], ask: "اقرأ المسودة واسأل" };
    case "confirm":
      return { ok: true, saved: true, items: [{ say: "مية وعشرين جنيه", said_as: "فطار" }] };
    case "cancel":
      return { ok: true, cancelled: true };
    case "analyze":
      return {
        ok: true,
        answer:
          "على المعدل ده هيخلص قبل القبض بحوالي تلات أيام. لو الدليفري بقى مرتين في الأسبوع بدل خمسة، هيوفّر حوالي ألف ومية ويوصل للقبض من غير سلف.",
        offer: "حد أسبوعي للدليفري",
      };
    case "memory":
      return { ok: true, items: [{ text: "مكالمة مع لوجي 12/12: اتفقوا إنه يقلل الدليفري لمرتين في الأسبوع." }] };
    default:
      return { ok: false, error: "unavailable_in_lab" };
  }
}

// ─── The session ───

interface Reply {
  id: string;
  user: string;
  words: string;
  tools: string[];
  audioMs: number;
  firstAudioMs: number | null;
  usage: { inText: number; inAudio: number; outAudio: number; thoughts: number };
  nudged: boolean;
  laughInWords: boolean;
  wav: string | null;
}

function wavFile(pcm: Buffer, rate = 24_000): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

function modalities(list: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!Array.isArray(list)) return out;
  for (const item of list as Json[]) {
    const modality = String(item.modality ?? "").toLowerCase();
    out[modality] = (out[modality] ?? 0) + Number(item.tokenCount ?? 0);
  }
  return out;
}

class LiveCall {
  private ws: WebSocket;
  private queue: Json[] = [];
  private waiters: Array<() => void> = [];
  closed: string | null = null;

  constructor() {
    this.ws = new WebSocket(URL, { headers: { "x-goog-api-key": KEY } });
    this.ws.on("message", (data) => {
      try {
        this.queue.push(JSON.parse(data.toString()));
      } catch {
        return;
      }
      this.wake();
    });
    this.ws.on("close", (code, reason) => {
      this.closed = `${code} ${reason.toString().slice(0, 200)}`;
      this.wake();
    });
    this.ws.on("error", (e) => {
      this.closed = `error ${e.message.slice(0, 200)}`;
      this.wake();
    });
  }

  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const fn of w) fn();
  }

  async open(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.ws.once("open", () => resolve());
      this.ws.once("error", (e) => reject(e));
    });
  }

  send(msg: Json) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
  }

  /** The next frame, or null after `ms` or when the socket closed. */
  async next(ms: number): Promise<Json | null> {
    const deadline = Date.now() + ms;
    for (;;) {
      const frame = this.queue.shift();
      if (frame) return frame;
      if (this.closed || Date.now() >= deadline) return null;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, Math.max(1, deadline - Date.now()));
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* already closed */
    }
  }
}

function setup(voice: string, arm: ArmId): Json {
  return {
    setup: {
      model: `models/${MODEL}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } }, languageCode: "ar-EG" },
        thinkingConfig: { thinkingLevel: "MINIMAL" },
      },
      systemInstruction: { parts: [{ text: instructionFor(arm) }] },
      inputAudioTranscription: { customVocabulary: ["لوجي", "حازم", "دليفري", "القبض"] },
      outputAudioTranscription: {},
      realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: 700, prefixPaddingMs: 200 } },
      contextWindowCompression: { triggerTokens: "9600", slidingWindow: { targetTokens: "3200" } },
      tools: [{ functionDeclarations: TOOLS.map((tool) => ({ ...tool, behavior: "NON_BLOCKING" })) }],
    },
  };
}

const LAUGH = /ه{3,}|هاها|ضحك|\(laugh|\[laugh|<laugh|😂|😄/i;

/** One user turn: send it, answer any tools, collect the reply until the model is done (one nudge if it stays silent). */
async function turn(call: LiveCall, id: string, text: string, dir: string, index: number): Promise<Reply> {
  const reply: Reply = {
    id, user: text, words: "", tools: [], audioMs: 0, firstAudioMs: null,
    usage: { inText: 0, inAudio: 0, outAudio: 0, thoughts: 0 }, nudged: false, laughInWords: false, wav: null,
  };
  const pcm: Buffer[] = [];
  const t0 = Date.now();
  call.send({ clientContent: { turns: [{ role: "user", parts: [{ text }] }], turnComplete: true } });
  let waitingForTool = false;
  for (;;) {
    const frame = await call.next(pcm.length ? 12_000 : 20_000);
    if (!frame) {
      if (!pcm.length && !reply.nudged && !call.closed) {
        reply.nudged = true;
        call.send({
          clientContent: {
            turns: [{ role: "user", parts: [{ text: "(ملاحظة من التطبيق #lab001: المستخدم خلص كلامه ومستني ردك. رد عليه دلوقتي في جملة أو اتنين.)" }] }],
            turnComplete: true,
          },
        });
        continue;
      }
      break;
    }
    if (frame.usageMetadata) {
      const u = frame.usageMetadata;
      const input = modalities(u.promptTokensDetails);
      const output = modalities(u.responseTokensDetails);
      reply.usage.inText += input.text ?? 0;
      reply.usage.inAudio += input.audio ?? 0;
      reply.usage.outAudio += output.audio ?? 0;
      reply.usage.thoughts += Number(u.thoughtsTokenCount ?? 0);
    }
    if (frame.toolCall?.functionCalls?.length) {
      const calls = frame.toolCall.functionCalls as Json[];
      reply.tools.push(...calls.map((c) => String(c.name)));
      waitingForTool = true;
      call.send({
        toolResponse: {
          functionResponses: calls.map((c) => ({
            id: c.id,
            name: c.name,
            response: { ...cannedAnswer(String(c.name)), scheduling: "WHEN_IDLE" },
          })),
        },
      });
      continue;
    }
    const content = frame.serverContent ?? {};
    for (const part of content.modelTurn?.parts ?? []) {
      if (part.inlineData?.data) {
        if (reply.firstAudioMs === null) reply.firstAudioMs = Date.now() - t0;
        pcm.push(Buffer.from(part.inlineData.data, "base64"));
      }
    }
    if (content.outputTranscription?.text) reply.words += content.outputTranscription.text;
    if (content.turnComplete) {
      // A turn that only called a tool closes before the answer: keep listening for the answer's own turn.
      if (waitingForTool) {
        waitingForTool = false;
        continue;
      }
      if (pcm.length) break;
    }
  }
  const audio = Buffer.concat(pcm);
  reply.audioMs = Math.round((audio.length / 2 / 24_000) * 1000);
  reply.words = reply.words.replace(/\s+/g, " ").trim();
  reply.laughInWords = LAUGH.test(reply.words);
  if (audio.length) {
    const file = `${String(index).padStart(2, "0")}-${id}.wav`;
    writeFileSync(join(dir, file), wavFile(audio));
    reply.wav = file;
  }
  return reply;
}

async function runVoice(voice: string, persona: ArmId, out: string, turns: number) {
  const dir = join(out, `${voice}-${persona}`);
  mkdirSync(dir, { recursive: true });
  const call = new LiveCall();
  await call.open();
  call.send(setup(voice, persona));
  const first = await call.next(15_000);
  if (!first || !("setupComplete" in first)) {
    call.close();
    return { voice, persona, error: call.closed ?? `no setupComplete: ${JSON.stringify(first).slice(0, 200)}`, replies: [] as Reply[] };
  }
  const replies: Reply[] = [];
  const script = scriptFor(persona).slice(0, turns);
  for (let i = 0; i < script.length; i++) {
    if (call.closed) break;
    const reply = await turn(call, script[i].id, script[i].text, dir, i);
    replies.push(reply);
    console.log(`  ${voice} ${script[i].id}: ${reply.audioMs} ms${reply.tools.length ? ` [${reply.tools.join(",")}]` : ""} — ${reply.words.slice(0, 90)}`);
  }
  const error = call.closed && replies.length < script.length ? call.closed : null;
  call.close();
  return { voice, persona, error, replies };
}

async function listVoices(language: string) {
  let token = "";
  const voices: Json[] = [];
  for (let page = 0; page < 20; page++) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/voices?type=prebuilt&pageSize=1000${token ? `&pageToken=${token}` : ""}`,
      { headers: { "x-goog-api-key": KEY } },
    );
    const body = (await res.json()) as { voices?: Json[]; nextPageToken?: string; error?: Json };
    if (body.error) throw new Error(`voices: ${body.error.status ?? ""} ${String(body.error.message ?? "").slice(0, 160)}`);
    voices.push(...(body.voices ?? []));
    token = body.nextPageToken ?? "";
    if (!token) break;
  }
  const picked = voices.filter((v) => String(v.language_code ?? v.languageCode ?? "").toLowerCase() === language.toLowerCase());
  console.log(`total ${voices.length}, ${language}: ${picked.length}`);
  for (const v of picked) {
    console.log([v.id ?? v.name, v.gender, v.pitch, v.persona, v.context, String(v.description ?? "").slice(0, 160)].join(" | "));
  }
}

async function main() {
  if (!KEY) throw new Error("GEMINI_API_KEY is not set in .env");
  if (args.includes("--list")) return listVoices(arg("list", "ar-EG"));

  const pairs = arg("voices", "")
    .split(",")
    .filter(Boolean)
    .map((pair) => {
      const [voice, persona] = pair.split(":");
      if (persona !== "loji" && persona !== "hazem") throw new Error(`"${pair}": write voice:loji or voice:hazem`);
      return { voice, persona: persona as ArmId };
    });
  if (!pairs.length) throw new Error("--voices voice:loji,voice:hazem");
  const turns = Number(arg("turns", "12"));
  const out = arg("out", join(".agents", "designs", "2026-12-20-two-characters", "lab", new Date().toISOString().replace(/[:.]/g, "-")));
  mkdirSync(out, { recursive: true });
  for (const persona of ["loji", "hazem"] as const) {
    writeFileSync(join(out, `instruction-${persona}.txt`), instructionFor(persona));
  }

  const results: Json[] = [];
  for (const [i, { voice, persona }] of pairs.entries()) {
    console.log(`${voice} as ${persona}`);
    let result = await runVoice(voice, persona, out, turns);
    // A quota refusal waits a minute and tries once more; the free tier counts tokens a minute per project.
    if (result.error && /quota|RESOURCE_EXHAUSTED|429/i.test(result.error)) {
      console.log(`  quota: waiting 65 s`);
      await new Promise((r) => setTimeout(r, 65_000));
      result = await runVoice(voice, persona, out, turns);
    }
    results.push(result);
    writeFileSync(join(out, "results.json"), JSON.stringify({ model: MODEL, at: new Date().toISOString(), results }, null, 2));
    if (i < pairs.length - 1) await new Promise((r) => setTimeout(r, 20_000));
  }

  const lines = [`# Persona lab ${new Date().toISOString()}`, "", `Model ${MODEL} at MINIMAL, ar-EG, typed turns.`, ""];
  for (const r of results) {
    const replies = r.replies as Reply[];
    const outAudio = replies.reduce((sum, x) => sum + x.usage.outAudio, 0);
    const ms = replies.reduce((sum, x) => sum + x.audioMs, 0);
    lines.push(`## ${r.voice} (${r.persona})${r.error ? ` — error: ${r.error}` : ""}`);
    lines.push(`- replies ${replies.length}, speech ${(ms / 1000).toFixed(1)} s, output audio tokens ${outAudio}, laughs in words ${replies.filter((x) => x.laughInWords).length}`);
    for (const x of replies) lines.push(`- ${x.id}${x.tools.length ? ` [${x.tools.join(",")}]` : ""}${x.nudged ? " (nudged)" : ""}: ${x.words}`);
    lines.push("");
  }
  writeFileSync(join(out, "summary.md"), lines.join("\n"));
  console.log(`\nwrote ${out}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
