/**
 * The models a small AI feature (goal analysis, business category suggestions, receipt images) asks, as the admin
 * set them in the console's «إعداد الذكاء» for that purpose and plan, in the console's order, then the server's own
 * Gemini key with the feature's default model, so a feature with no models assigned keeps working as before.
 */
import { resolveAdminRoutes, type AiPurpose, type AiTier } from "./ai-gateway";
import { env } from "./env";
import { asLlmProtocol, type LlmRoute } from "./llm-router";
import { createLogger } from "./log";
import { mapModelName } from "./model-mapper";

const log = createLogger("feature-routes");

export type FeaturePurpose = Extract<AiPurpose, "goal" | "business" | "ocr">;

function tierOf(plan: string | null | undefined): AiTier {
  return plan === "ultra" ? "ultra" : plan === "pro" ? "pro" : "free";
}

export async function resolveFeatureRoutes(
  purpose: FeaturePurpose,
  plan: string | null | undefined,
  fallbackModel: string,
  settings: Record<string, string>,
): Promise<LlmRoute[]> {
  const admin = await resolveAdminRoutes(purpose, tierOf(plan)).catch((err: unknown) => {
    log.warn({ err, event: "feature_routes.admin_unavailable", purpose }, "Admin routes unavailable");
    return { preferred: null, routes: [] };
  });
  const routes: LlmRoute[] = admin.routes.map((route, index) => ({
    slug: route.slug,
    protocol: asLlmProtocol(route.protocol),
    baseUrl: route.baseUrl,
    apiKey: route.apiKey,
    model: route.model,
    priority: index,
    providerId: route.providerId,
    suppressReasoning: route.suppressReasoning,
  }));
  const serverKey = settings.ai_api_key || env.GEMINI_API_KEY || "";
  const model = mapModelName(fallbackModel);
  if (serverKey && !routes.some((route) => route.protocol === "gemini" && route.model === model && route.apiKey === serverKey)) {
    routes.push({ slug: "gemini", protocol: "gemini", baseUrl: "", apiKey: serverKey, model, priority: routes.length });
  }
  return routes.filter((route) => route.apiKey && route.model);
}
