/**
 * Turning a voice note into words, for the app (`ai.parseVoiceExpense`) and for WhatsApp. Whoever sent it, the order is
 * the same: the length is measured from the file, the plan's seconds are checked, what it may cost is taken out of the
 * day's ceilings, and only then is a model asked.
 */
import { GoogleGenerativeAI } from "@google/generative-ai";
import { TRPCError } from "@trpc/server";
import { voiceUsage } from "../../../db/schema";
import { recordAiLedger } from "../../lib/ai-ledger";
import { aiCallCost } from "../../lib/ai-pricing";
import { assertAiBudget, trackAiTokens } from "../../lib/ai-usage-policy";
import { audioSeconds } from "../../lib/audio-length";
import { reserveDailyAiCost } from "../../lib/feature-switches";
import { createLogger } from "../../lib/log";
import { isGroqModel } from "../../lib/model-mapper";
import { getSystemSettings } from "../../lib/settings-cache";
import { resolveSpeechRoutes, type SpeechRoute } from "../../lib/speech-routes";
import { base64Payload, checkVoiceIntake, normalizeAudioMime, resolveVoiceLimits, speechTokens, type VoiceRejection } from "../../lib/voice-intake-gate";
import { db } from "../../queries/connection";
import { voiceMonth } from "../entitlements/voice";
import { getVoiceSecondsThisMonth } from "./voice-seconds";

const log = createLogger("speech");

type Speaker = { id: number; type: "oauth" | "local"; plan?: string | null };
type Settings = Record<string, string>;

/** A recording the plan has room for. */
export interface VoiceNote {
  base64: string;
  mimeType: string;
  /** Its measured length: what the month is charged and what its cost is worked out from. */
  seconds: number;
}

const LIMIT_KIND: Partial<Record<VoiceRejection, string>> = {
  monthly_limit_reached: "voice_seconds",
  monthly_limit_exceeded: "voice_seconds",
  per_request_limit: "voice_duration",
};
const BAD_FILE = new Set<VoiceRejection | undefined>(["payload_too_large", "unsupported_media_type", "invalid_duration"]);

/** Measures a recording and holds it to the plan's seconds; refuses in the person's words. Pays for nothing. */
export async function admitVoiceNote(user: Speaker, settings: Settings, audio: { audioBase64: string; mimeType: string }): Promise<VoiceNote> {
  const plan = user.plan || "free";
  const base64 = base64Payload(audio.audioBase64);
  const verdict = checkVoiceIntake({
    plan,
    mimeType: audio.mimeType,
    audioBase64: base64,
    measuredSeconds: audioSeconds(Buffer.from(base64, "base64")),
    usedSeconds: await getVoiceSecondsThisMonth(user.id, user.type),
    limits: resolveVoiceLimits(settings, plan),
  });
  if (!verdict.allowed) {
    const limitKind = verdict.reason && LIMIT_KIND[verdict.reason];
    throw new TRPCError({
      code: BAD_FILE.has(verdict.reason) ? "BAD_REQUEST" : "FORBIDDEN",
      message: verdict.message!,
      ...(limitKind ? { cause: { limitKind } } : {}),
    });
  }
  return { base64, mimeType: normalizeAudioMime(audio.mimeType), seconds: verdict.billableSeconds };
}

/** The most one try at it is billed, in tokens. */
export function voiceNoteTokens(note: VoiceNote): number {
  const { input, output } = speechTokens(note.seconds);
  return input + output;
}

export interface HeardVoiceNote {
  /** Null when no model answered. */
  text: string | null;
  model: string;
  /** What every try was billed, or may have been. */
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  attempts: number;
}

/**
 * Asks the console's speech models in turn (api/lib/speech-routes.ts). What the note may cost is held out of the day's
 * ceilings while it runs, and every try that may have been paid for is written in the ledger.
 */
export async function transcribeVoiceNote(user: Speaker, settings: Settings, note: VoiceNote, routes: SpeechRoute[]): Promise<HeardVoiceNote> {
  const most = speechTokens(note.seconds);
  const priceOf = async (route: SpeechRoute, input: number, output: number, cached = 0) =>
    (await aiCallCost(route.provider, route.model, { promptTokens: input, completionTokens: output, cachedTokens: cached })).usd;
  const dearest = Math.max(0, ...(await Promise.all(routes.map((route) => priceOf(route, most.input, most.output)))));
  const settle = await reserveDailyAiCost(settings, user.plan || "free", dearest);

  const heard: HeardVoiceNote = { text: null, model: "", tokens: 0, inputTokens: 0, outputTokens: 0, attempts: 0 };
  let spentUsd = 0;
  try {
    for (const route of routes) {
      const started = Date.now();
      const attempt = (heard.attempts += 1);
      const row = { userId: user.id, userType: user.type, channel: "speech", providerSlug: route.provider, modelId: route.model };
      try {
        const answer = await runSTTPipeline(note.base64, note.mimeType, route.apiKey, route.model);
        const estimated = answer.tokensUsed === 0;
        const input = answer.inputTokens || (estimated ? most.input : 0);
        const output = Math.max(answer.outputTokens, answer.tokensUsed - input);
        heard.tokens += answer.tokensUsed || most.input;
        spentUsd += await priceOf(route, input, output, answer.cachedTokens);
        void recordAiLedger({ ...row, promptTokens: input, completionTokens: output, cachedTokens: answer.cachedTokens,
          latencyMs: Date.now() - started, metadata: { attempt, estimated } });
        return { ...heard, text: answer.text, model: answer.modelUsed, inputTokens: answer.inputTokens, outputTokens: answer.outputTokens };
      } catch (error) {
        // An HTTP error is an answer nobody is billed for; anything else (a timeout, a dropped connection) may have been
        // paid, so it is counted at the most it could be.
        const status = (error as { status?: unknown }).status;
        const refused = typeof status === "number" && status >= 400;
        const input = refused ? 0 : most.input;
        const output = refused ? 0 : most.output;
        heard.tokens += input + output;
        if (!refused) spentUsd += await priceOf(route, input, output);
        log.warn({ event: "speech.route_failed", provider: route.provider, model: route.model, status: refused ? status : 0 }, "Speech route failed");
        void recordAiLedger({ ...row, promptTokens: input, completionTokens: output, httpStatus: refused ? status : 0,
          latencyMs: Date.now() - started, finishReason: "failed", metadata: { attempt, estimated: !refused } });
      }
    }
    return heard;
  } finally {
    settle(spentUsd);
  }
}

/** Counts a heard recording against the month's seconds. Never fails the person's request. */
export async function chargeVoiceSeconds(user: Speaker, seconds: number): Promise<void> {
  try {
    await db.insert(voiceUsage).values({ userId: user.id, userType: user.type, durationSeconds: seconds, month: voiceMonth(), source: "gemini_stt" });
  } catch (error) {
    log.warn({ err: error, event: "speech.seconds_uncounted" }, "The recording's seconds were not counted");
  }
}

/**
 * The words of a WhatsApp voice note, for the assistant; empty when nothing clear was said. It is held to the plan's
 * recording seconds and to the general AI allowance the assistant spends from.
 */
export async function hearVoiceNote(user: Speaker, audio: { bytes: Uint8Array; mimeType: string }): Promise<string> {
  const settings = await getSystemSettings();
  const plan = user.plan || "free";
  const note = await admitVoiceNote(user, settings, { audioBase64: Buffer.from(audio.bytes).toString("base64"), mimeType: audio.mimeType });
  await assertAiBudget({ id: user.id, type: user.type, plan }, "speech", voiceNoteTokens(note), settings);
  const heard = await transcribeVoiceNote(user, settings, note, resolveSpeechRoutes(settings, plan));
  if (heard.tokens > 0) await trackAiTokens(user, heard.tokens, "speech", heard.model || undefined);
  if (heard.text === null) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "مش قادرين نسمع التسجيل دلوقتي. جرّب كمان شوية." });
  await chargeVoiceSeconds(user, note.seconds);
  return heard.text.trim();
}

/** One request to one speech model: Whisper on Groq, or Gemini. */
export async function runSTTPipeline(base64Audio: string, mimeType: string, apiKey: string, modelName: string) {
  if (isGroqModel(modelName)) {
    // Whisper takes its prompt as words to expect, not as instructions.
    const expected =
      "مصاريف مصرية: اوبر كريم بنزين كهربا فودافون فاليو انستاباي. اديت صرفت دفعت ركبت فطرت اكلت اشتريت جبت حولت قبضت سلفت. صاحبي اخويا مراتي بابا ماما. ميه ميتين الف خمسين.";
    const form = new FormData();
    form.append("file", new Blob([Buffer.from(base64Audio, "base64")], { type: mimeType }), mimeType === "audio/ogg" ? "audio.ogg" : "audio.m4a");
    form.append("model", modelName);
    form.append("prompt", expected);
    form.append("language", "ar");
    const res = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${apiKey}` }, body: form });
    if (!res.ok) throw Object.assign(new Error(`Groq speech answered ${res.status}`), { status: res.status });
    const data = (await res.json()) as { text?: string };
    return { text: data.text || "", tokensUsed: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, modelUsed: modelName };
  }

  // Digits, Egyptian verbs and names as spoken: what the reader of the sentence expects.
  const model = new GoogleGenerativeAI(apiKey).getGenerativeModel({ model: modelName });
  const { response } = await model.generateContent([
    "حوّل الصوت لنص مصري عامي. أرقام بأرقام (50 مش خمسين). لا تضف شرح.",
    { inlineData: { data: base64Audio, mimeType } },
  ]);
  const usage = response.usageMetadata;
  return {
    text: response.text(),
    tokensUsed: usage?.totalTokenCount || 0,
    inputTokens: usage?.promptTokenCount ?? 0,
    outputTokens: usage?.candidatesTokenCount ?? 0,
    cachedTokens: usage?.cachedContentTokenCount ?? 0,
    modelUsed: modelName,
  };
}
