/**
 * Route resolution for Receipt Engine v2 (`ocr` purpose).
 *
 * Order:
 *   1. Admin-configured `ocr` routes from the console (ANY multimodal protocol: Gemini, OpenAI, Anthropic).
 *   2. Built-in Gemini keys (`ai_api_key`, `ai_api_key_2`, `ai_api_key_3` / `GEMINI_API_KEY`) using a high-RPD
 *      default (`gemini-3.5-flash-lite`) first, falling back to `gemini-3.1-flash-lite` then `gemini-3.8-flash`
 *      so free-tier 20 RPD caps on 3.8 Flash never block receipt scanning.
 */
import { env } from "../env";
import { resolveFeatureRoutes } from "../feature-routes";
import type { LlmRoute } from "../llm-router";
import { mapModelName } from "../model-mapper";

/** Default high-RPD Gemini vision chain when the admin did not pin custom `ocr` routes. */
export const DEFAULT_RECEIPT_MODELS = [
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.8-flash",
] as const;

export const DEFAULT_RECEIPT_PRIMARY_MODEL = DEFAULT_RECEIPT_MODELS[0];

function geminiKeysOf(settings: Record<string, string>): Array<{ slug: string; apiKey: string }> {
  const raw = [
    { slug: "gemini", apiKey: (settings.ai_api_key || env.GEMINI_API_KEY || "").trim() },
    { slug: "gemini-secondary", apiKey: (settings.ai_api_key_2 || "").trim() },
    { slug: "gemini-tertiary", apiKey: (settings.ai_api_key_3 || "").trim() },
  ];
  const seen = new Set<string>();
  return raw.filter((entry) => {
    if (!entry.apiKey || seen.has(entry.apiKey)) return false;
    seen.add(entry.apiKey);
    return true;
  });
}

export async function resolveReceiptRoutes(
  plan: string | null | undefined,
  settings: Record<string, string>,
): Promise<LlmRoute[]> {
  // Admin routes for `ocr` come first (any vision-capable protocol), plus the primary fallback.
  const primaryFallback = mapModelName(DEFAULT_RECEIPT_PRIMARY_MODEL);
  const fromAdmin = await resolveFeatureRoutes("ocr", plan, primaryFallback, settings);

  const routes: LlmRoute[] = [...fromAdmin];
  const seen = new Set(routes.map((r) => `${r.protocol}::${r.apiKey}::${r.model}`));

  const add = (route: Omit<LlmRoute, "priority">) => {
    const key = `${route.protocol}::${route.apiKey}::${route.model}`;
    if (!route.apiKey || !route.model || seen.has(key)) return;
    seen.add(key);
    routes.push({ ...route, priority: routes.length });
  };

  // Multi-key + multi-model built-in Gemini fallback chain.
  const keys = geminiKeysOf(settings);
  for (const modelId of DEFAULT_RECEIPT_MODELS) {
    const mapped = mapModelName(modelId);
    for (const key of keys) {
      add({ slug: key.slug, protocol: "gemini", baseUrl: "", apiKey: key.apiKey, model: mapped });
    }
  }

  return routes.map((route, index) => ({ ...route, priority: index }));
}
