/**
 * What the admin console can assign a model to, and the prices providers publish for the models the app uses by
 * default. Shared by the server (api/lib/ai-pricing.ts, the admin routes) and the console's model form.
 */

/** Purposes the server reads from the admin's routes (`resolveAdminRoutes`); a model may serve several. */
export const AI_ROUTED_PURPOSES = [
  { id: "classification", label: "تصنيف المصاريف" },
  { id: "chat", label: "الشات" },
  { id: "report", label: "التقارير الشهرية" },
  { id: "embedding", label: "البحث بالمعنى (Embeddings)" },
  // Only the models assigned here read bank messages; with none, the server's Gemini key does (decision 0025).
  { id: "sms", label: "قراءة رسايل البنوك والمحافظ" },
  // Reading an image needs a Gemini model today: the first Gemini model here reads receipts.
  { id: "ocr", label: "قراءة صور الإيصالات (Gemini بس)" },
  { id: "goal", label: "تحليل الأهداف" },
  { id: "business", label: "اقتراحات فئات النشاط التجاري" },
  // The live call's deep thinking (api/services/voice/analyst): with no model here, the server's Gemini keys and
  // `voice_analyst_model`. Any provider with tool calling works (Gemini, OpenAI-compatible such as DeepSeek, Claude).
  { id: "voice_analyst", label: "المحلل في المكالمة الصوتية" },
] as const;

export type AiRoutedPurpose = (typeof AI_ROUTED_PURPOSES)[number]["id"];

export const AI_PLAN_TIERS = ["free", "pro", "ultra"] as const;

/**
 * Published paid-tier prices, USD per million text tokens, output including thinking. Google's page, checked
 * 2026-11-30 (https://aistudio.google.com/docs/pricing); 3.8 Flash's rates double on 2027-01-01. `cacheStorage` is
 * what a context cache costs per million tokens per hour it exists (Gemini's free tier has no caching for the
 * Flash-Lite models). Claude's from Anthropic. Any other model is priced by the admin in the console.
 */
export const PUBLISHED_RATES: Record<string, { input: number; output: number; cached?: number; cacheStorage?: number }> = {
  "gemini-3.8-flash": { input: 0.75, output: 3.75, cached: 0.075, cacheStorage: 0.5 },
  "gemini-3.5-flash": { input: 1.5, output: 9.0 },
  "gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cached: 0.03, cacheStorage: 1 },
  "gemini-3.1-flash-lite": { input: 0.25, output: 1.5, cached: 0.025, cacheStorage: 1 },
  "gemini-embedding-2": { input: 0.2, output: 0 },
  // Anthropic's published prices for the current Claude models, checked 2026-11-05; cache reads 2026-11-30 (0.1x input,
  // 0.05x on Sonnet 5.5 and Opus 5.5). Haiku 5.5 is $0.50 / $2.50 for a prompt over 100K tokens; this app's prompts are
  // far below that.
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cached: 0.01 },
  "claude-sonnet-5-5": { input: 2, output: 10, cached: 0.1 },
  "claude-opus-5-5": { input: 4, output: 20, cached: 0.2 },
  "claude-fable-5-1": { input: 10, output: 50, cached: 0.25 },
};

/**
 * Calls an hour from which a context cache costs less than sending the prompt each time: its storage per hour against
 * what each call saves. The prompt's length cancels out. Null for a model without published cache prices.
 */
export function promptCacheBreakEvenPerHour(model: string): number | null {
  const rates = PUBLISHED_RATES[model];
  if (!rates?.cached || !rates.cacheStorage || rates.input <= rates.cached) return null;
  return rates.cacheStorage / (rates.input - rates.cached);
}
