/**
 * Which models turn a voice note into text, and with which key, as the admin set them in the console's «تحويل الصوت
 * لكلام» tab: per plan (Ultra uses Pro's), the service, the model and the key slot, then the one fallback model.
 * Both speech endpoints read this, so a voice note and `ai.speechToText` can never disagree.
 */
import { env } from "./env";
import { isGroqModel, mapModelName } from "./model-mapper";

/** What answers when the admin never chose a model, mapped through `mapModelName` like any other name. */
export const SPEECH_DEFAULT_MODEL = "gemini-1.5-flash";
export const SPEECH_DEFAULT_FALLBACK = "gemini-2.0-flash";

export interface SpeechRoute {
  provider: "gemini" | "groq";
  model: string;
  apiKey: string;
  /** Which Gemini key it uses, for the trace; null for Groq. */
  slot: "key1" | "key2" | null;
}

type Settings = Record<string, string | undefined>;

/** The console's settings group for a plan: Free has its own, Pro and Ultra share Pro's. */
export function speechPlanOf(plan: string | null | undefined): "free" | "pro" {
  return plan === "pro" || plan === "ultra" ? "pro" : "free";
}

function geminiKey(cfg: Settings, slot: "key1" | "key2"): string {
  if (slot === "key2") {
    const second = cfg.stt_api_key_2 || cfg.ai_api_key_2;
    if (second) return second;
  }
  if (cfg.stt_api_key && cfg.stt_api_key !== "YOUR_GEMINI_API_KEY_HERE") return cfg.stt_api_key;
  return cfg.ai_api_key || env.GEMINI_API_KEY || "";
}

function route(cfg: Settings, modelName: string, provider: "gemini" | "groq", slot: "key1" | "key2"): SpeechRoute {
  const model = mapModelName(modelName);
  if (provider === "groq") return { provider, model, apiKey: cfg.groq_api_key || env.GROQ_API_KEY || "", slot: null };
  return { provider, model, apiKey: geminiKey(cfg, slot), slot };
}

/**
 * The routes to try in order: the plan's model on the plan's service and key, the fallback model, and the fallback on
 * the second Gemini key when one is set. Routes without a key, and repeats of the same model and key, are left out.
 */
export function resolveSpeechRoutes(cfg: Settings, plan: string | null | undefined): SpeechRoute[] {
  const group = speechPlanOf(plan);
  const modelName = cfg[`${group}_stt_model`] || cfg.stt_model || SPEECH_DEFAULT_MODEL;
  const chosen = cfg[`${group}_stt_provider`];
  // The service the admin chose; a model that is clearly the other service's names its own.
  const provider: "gemini" | "groq" = isGroqModel(modelName) ? "groq" : chosen === "groq" && !mapModelName(modelName).startsWith("gemini-") ? "groq" : "gemini";
  const slot = cfg[`${group}_stt_key_slot`] === "key2" ? "key2" : "key1";
  const fallbackName = cfg.stt_fallback_model || SPEECH_DEFAULT_FALLBACK;
  const fallbackProvider = isGroqModel(fallbackName) ? "groq" : "gemini";

  const candidates = [
    route(cfg, modelName, provider, slot),
    route(cfg, fallbackName, fallbackProvider, "key1"),
    ...(fallbackProvider === "gemini" && (cfg.stt_api_key_2 || cfg.ai_api_key_2) ? [route(cfg, fallbackName, "gemini", "key2")] : []),
  ];
  const seen = new Set<string>();
  return candidates.filter((item) => {
    const id = `${item.provider}:${item.model}:${item.apiKey}`;
    if (!item.apiKey || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
