/**
 * Spoken turns for the voice evaluation (`run.ts --audio`): each user line said aloud in Egyptian Arabic by Gemini's
 * text-to-speech, as 16 kHz mono PCM16, the format the phone app streams. A typed turn reaches the model as text and
 * is billed as text; a spoken one is billed as audio and stays in the context as audio, so only spoken turns measure
 * what a minute of a real call costs.
 *
 * The audio is cached by the line and the voice under `.agents/` (git ignores it), so a run repeated on the same cases
 * pays for speech once and hears the same audio. Google's free tier allows ten speech requests a day per model, so a
 * model that answers 429 is left for the rest of the run and the next one is tried, on the same key: the eval never
 * moves a quota-limited workload to another project's key.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const CACHE = process.env.VOICE_EVAL_TTS_CACHE ?? join(".agents", "designs", "2026-12-14-voice-quality-cost", "tts-cache");
const TTS_MODELS = (process.env.VOICE_EVAL_TTS_MODEL ?? "gemini-3.8-flash-tts,gemini-3.8-flash-lite-tts,gemini-3.1-flash-tts-preview,gemini-2.5-flash-preview-tts,gemini-2.5-pro-preview-tts")
  .split(",").map((model) => model.trim()).filter(Boolean);
/** Models that refused for quota in this run. */
const exhausted = new Set<string>();
/** Two speakers, so the model hears more than one voice across a run. */
const SPEAKERS = ["Kore", "Puck"] as const;

/** 24 kHz to 16 kHz by linear interpolation: enough for speech recognition, which is all the model does with it. */
export function resample24to16(pcm24: Buffer): Buffer {
  const input = new Int16Array(pcm24.buffer, pcm24.byteOffset, Math.floor(pcm24.length / 2));
  const length = Math.floor((input.length * 2) / 3);
  const out = Buffer.alloc(length * 2);
  for (let i = 0; i < length; i += 1) {
    const at = (i * 3) / 2;
    const left = Math.floor(at);
    const right = Math.min(input.length - 1, left + 1);
    const value = input[left] + (input[right] - input[left]) * (at - left);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value))), i * 2);
  }
  return out;
}

/** The line as 16 kHz PCM16, from the cache or from the provider. */
export async function speakLine(text: string, apiKeys: string[], speaker = 0): Promise<Buffer> {
  const voice = SPEAKERS[speaker % SPEAKERS.length];
  // The first files were keyed with the first model's name; the key keeps that prefix so they stay valid.
  const key = createHash("sha256").update(`gemini-3.8-flash-tts|${voice}|${text}`).digest("hex").slice(0, 32);
  const file = join(CACHE, `${key}.pcm`);
  if (existsSync(file)) return readFileSync(file);
  const apiKey = apiKeys[0];
  if (!apiKey) throw new Error("no_key");
  let lastError = "tts_quota";
  for (const model of TTS_MODELS.filter((name) => !exhausted.has(name))) {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
        body: JSON.stringify({
          contents: [{ parts: [{ text }] }],
          generationConfig: {
            responseModalities: ["AUDIO"],
            speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
          },
        }),
        signal: AbortSignal.timeout(60_000),
      },
    );
    if (!response.ok) {
      lastError = `tts_http_${response.status}`;
      if (response.status === 429 || response.status === 404) {
        exhausted.add(model);
        continue;
      }
      break;
    }
    const body = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>;
    };
    const data = body.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)?.inlineData?.data;
    if (!data) {
      lastError = "tts_no_audio";
      continue;
    }
    const pcm = resample24to16(Buffer.from(data, "base64"));
    mkdirSync(CACHE, { recursive: true });
    writeFileSync(file, pcm);
    return pcm;
  }
  throw new Error(lastError);
}

/** 16 kHz, 16-bit mono: 32 bytes a millisecond. */
export const pcmMs = (pcm: Buffer): number => pcm.length / 32;
