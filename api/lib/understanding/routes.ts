/**
 * Which models may read a sentence, in order.
 *
 * The admin's models for purpose `classification` lead, in the console's order: Ultra's, Pro's, and Free's once the
 * admin gave Free models of its own (until then Free shares Pro's). The built-in providers that have a key follow, so
 * an install with an empty
 * providers table still reads sentences and a provider outage moves to the next one. The
 * engine never names a vendor: it takes whatever this returns.
 *
 * Built-in keys and models use the same provider configuration as the other AI features.
 */
import { resolveAdminRoutes, type AiTier } from "../ai-gateway";
import { recordingQualityTier } from "../ai-usage-policy";
import { env } from "../env";
import { buildProviderChain } from "../llm-provider-chain";
import { asLlmProtocol, type LlmRoute } from "../llm-router";
import { createLogger } from "../log";
import { coerceModelForProvider, defaultGeminiModelForPlan } from "../model-mapper";

const log = createLogger("understanding.routes");

/** The built-in fallback: Gemini with the plan's model, and the keys of the other built-in providers. */
export function builtinRouting(tier: AiTier, settings: Record<string, string>) {
  const planModel = tier === "ultra" ? settings.ai_model_ultra : tier === "pro" ? settings.ai_model_pro : settings.ai_model_free;
  return {
    // Through `mapModelName`, so console shorthand and retired ids land on a real model (golden rule 9).
    model: coerceModelForProvider(planModel || defaultGeminiModelForPlan(tier), "gemini", tier),
    keys: {
      gemini: settings.ai_api_key || env.GEMINI_API_KEY || settings.ai_api_key_2 || "",
      geminiSecondary: settings.ai_api_key_2 || "",
      geminiTertiary: settings.ai_api_key_3 || "",
      groq: settings.groq_api_key || env.GROQ_API_KEY || "",
      fireworks: settings.fireworks_api_key || env.FIREWORKS_API_KEY || "",
      nvidia: settings.nvidia_api_key || env.NVIDIA_API_KEY || "",
    },
  };
}

/**
 * The plan whose classification routes a recording uses: Ultra its own, Pro its own, and Free its own once the admin
 * gave Free models of its own; until then Free shares Pro's, so a free user's recording is read as well as a paying
 * user's. Usage and limits still belong to the person's real plan.
 */
export async function classificationTier(plan: string): Promise<{ tier: AiTier; admin: Awaited<ReturnType<typeof resolveAdminRoutes>> }> {
  const read = (tier: AiTier) => resolveAdminRoutes("classification", tier).catch((err: unknown) => {
    // The console's routes are unreadable (the database or the key ring): the built-ins still answer.
    log.warn({ err, event: "understanding.admin_routes_failed", tier }, "Admin routes unavailable for understanding");
    return { preferred: null, routes: [] };
  });
  const own: AiTier = plan === "ultra" ? "ultra" : plan === "pro" ? "pro" : "free";
  const admin = await read(own);
  if (own !== "free" || admin.routes.length) return { tier: own, admin };
  return { tier: recordingQualityTier(plan), admin: await read(recordingQualityTier(plan)) };
}

export async function resolveUnderstandingRoutes(plan: string, settings: Record<string, string>): Promise<LlmRoute[]> {
  const { tier, admin } = await classificationTier(plan);
  const builtin = builtinRouting(tier, settings);
  return buildProviderChain({
    preferred: admin.preferred?.slug || "gemini",
    preferredModel: admin.preferred?.model || builtin.model,
    plan: tier,
    keys: builtin.keys,
    keepAdminOrder: true,
    // `resolveAdminRoutes` returns the console's order; the index keeps it whatever priorities the rows carry.
    dbRoutes: admin.routes.map((route, index) => ({
      slug: route.slug,
      protocol: asLlmProtocol(route.protocol),
      baseUrl: route.baseUrl,
      apiKey: route.apiKey,
      model: route.model,
      priority: index,
      providerId: route.providerId,
      suppressReasoning: route.suppressReasoning,
    })),
  });
}
