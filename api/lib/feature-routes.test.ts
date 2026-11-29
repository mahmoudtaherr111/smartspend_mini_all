import { beforeEach, describe, expect, it, vi } from "vitest";

const gateway = vi.hoisted(() => ({ resolveAdminRoutes: vi.fn() }));
vi.mock("./ai-gateway", () => gateway);
vi.mock("./env", () => ({ env: { GEMINI_API_KEY: "" } }));

import { resolveFeatureRoutes } from "./feature-routes";

const adminRoute = (slug: string, protocol: string, model: string) => ({ slug, protocol, baseUrl: "", apiKey: `${slug}-key`, model, priority: 9, providerId: 1, suppressReasoning: false });

beforeEach(() => gateway.resolveAdminRoutes.mockReset());

describe("feature routes follow the console", () => {
  it("asks the admin's models for the purpose and plan in order, then the server's Gemini key", async () => {
    gateway.resolveAdminRoutes.mockResolvedValue({ preferred: null, routes: [adminRoute("openrouter", "openai", "qwen/qwen3-32b"), adminRoute("anthropic", "anthropic", "claude-haiku-5-5")] });
    const routes = await resolveFeatureRoutes("goal", "pro", "gemini-3.5-flash-lite", { ai_api_key: "gem-key" });
    expect(gateway.resolveAdminRoutes).toHaveBeenCalledWith("goal", "pro");
    expect(routes.map((route) => [route.slug, route.model, route.priority])).toEqual([
      ["openrouter", "qwen/qwen3-32b", 0], ["anthropic", "claude-haiku-5-5", 1], ["gemini", "gemini-3.5-flash-lite", 2],
    ]);
  });

  it("keeps working on the server's key when the admin assigned nothing", async () => {
    gateway.resolveAdminRoutes.mockResolvedValue({ preferred: null, routes: [] });
    const routes = await resolveFeatureRoutes("business", "free", "gemini-3.1-flash-lite", { ai_api_key: "gem-key" });
    expect(routes).toEqual([expect.objectContaining({ slug: "gemini", apiKey: "gem-key", model: "gemini-3.1-flash-lite" })]);
  });

  it("has no route without any key", async () => {
    gateway.resolveAdminRoutes.mockResolvedValue({ preferred: null, routes: [] });
    expect(await resolveFeatureRoutes("ocr", "free", "gemini-3.5-flash", {})).toEqual([]);
  });
});
