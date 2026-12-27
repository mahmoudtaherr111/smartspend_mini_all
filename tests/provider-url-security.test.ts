/**
 * Provider addresses are public HTTPS hosts only, and changing a connector's address or protocol requires entering
 * the key again so a saved key is never sent to a different host or an internal network address.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  providers: [] as Array<{
    id: number;
    slug: string;
    displayName: string;
    protocol: string;
    baseUrl: string;
    apiKeyEncrypted: string;
    priority: number;
    isActive: boolean;
  }>,
  fetchCalls: [] as Array<{ url: string; headers?: Record<string, string>; redirect?: RequestRedirect }>,
  adminChatRoutes: null as null | Array<{
    slug: string;
    protocol: "openai" | "anthropic" | "gemini";
    baseUrl: string;
    apiKey: string;
    model: string;
    priority: number;
    providerId: number;
    suppressReasoning: boolean;
  }>,
}));

vi.mock("../api/lib/ai-gateway", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/lib/ai-gateway")>();
  return {
    ...actual,
    invalidateAiConfig: vi.fn(async () => undefined),
    resolveAdminRoutes: vi.fn(async (purpose: string, tier: string) => {
      if (state.adminChatRoutes !== null && (purpose === "chat" || purpose === "voice_analyst")) {
        return { preferred: null, routes: state.adminChatRoutes };
      }
      return actual.resolveAdminRoutes(purpose as never, tier as never);
    }),
  };
});

vi.mock("../api/lib/settings-cache", () => ({
  getSystemSettings: vi.fn(async () => ({})),
}));

vi.mock("../api/services/voice/analyst/gemini", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/services/voice/analyst/gemini")>();
  return {
    ...actual,
    analystKeys: vi.fn(async () => []),
  };
});

vi.mock("../api/lib/admin-audit", () => ({
  logAdminAction: vi.fn(async () => undefined),
}));

vi.mock("../api/queries/connection", () => ({
  db: {
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        where: vi.fn(() => ({
          limit: vi.fn(async () => state.providers.slice(0, 1)),
        })),
      })),
    })),
    insert: vi.fn(() => ({
      values: vi.fn(async () => [{ insertId: 10 }]),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(async () => undefined),
      })),
    })),
  },
}));

import { adminRouter } from "../api/admin-router";
import { discoverRemoteModels } from "../api/lib/ai-gateway";
import { callClaude } from "../api/lib/anthropic-client";
import { embedTexts } from "../api/lib/embedding-provider";
import { executeLlmChain, resetCircuitBreakers } from "../api/lib/llm-router";
import { agentModelStep } from "../api/services/agent/model";
import { analystProviderStep } from "../api/services/voice/analyst/providers";

function adminCaller() {
  return adminRouter.createCaller({
    user: { id: 1, name: "Admin", type: "local", role: "admin", plan: "free", staffUntil: Date.now() + 3_600_000 },
    req: new Request("http://localhost/api/trpc"),
    ip: "127.0.0.1",
  } as never);
}

describe("AI provider URL validation and re-keying", () => {
  beforeEach(() => {
    state.providers = [
      {
        id: 7,
        slug: "custom",
        displayName: "Custom",
        protocol: "openai",
        baseUrl: "https://api.openai.com/v1",
        apiKeyEncrypted: "saved-secret-key",
        priority: 10,
        isActive: true,
      },
    ];
    state.fetchCalls = [];
    state.adminChatRoutes = null;
    resetCircuitBreakers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        state.fetchCalls.push({
          url: String(input),
          headers: init?.headers as Record<string, string> | undefined,
          redirect: init?.redirect,
        });
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }),
    );
  });

  it("refuses private, loopback, and plain-HTTP addresses in discoverRemoteModels without sending the key", async () => {
    for (const bad of [
      "http://127.0.0.1:8080/v1",
      "https://127.0.0.1/v1",
      "http://169.254.169.254/latest",
      "https://10.0.0.5/v1",
      "https://localhost/v1",
      "http://api.openai.com/v1",
    ]) {
      await expect(discoverRemoteModels(bad, "secret-key", "openai")).rejects.toThrow();
    }
    expect(state.fetchCalls).toEqual([]);
  });

  it("refuses adding a provider with an internal or non-HTTPS address", async () => {
    await expect(
      adminCaller().addAiProvider({
        slug: "local-probe",
        displayName: "Probe",
        protocol: "openai",
        baseUrl: "http://127.0.0.1:9999/v1",
        apiKey: "k",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      adminCaller().addAiProvider({
        slug: "internal-probe",
        displayName: "Probe",
        protocol: "openai",
        baseUrl: "https://10.0.0.1/v1",
        apiKey: "k",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("refuses changing a provider's baseUrl or protocol without providing a new apiKey", async () => {
    await expect(
      adminCaller().updateAiProvider({
        id: 7,
        baseUrl: "https://1.1.1.1/v1",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await expect(
      adminCaller().updateAiProvider({
        id: 7,
        protocol: "anthropic",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("refuses changing a provider's baseUrl to a private or non-HTTPS address even with a new apiKey", async () => {
    await expect(
      adminCaller().updateAiProvider({
        id: 7,
        baseUrl: "http://127.0.0.1:8080/v1",
        apiKey: "new-key",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("allows changing baseUrl when it is a public HTTPS address and a new apiKey is supplied", async () => {
    await expect(
      adminCaller().updateAiProvider({
        id: 7,
        baseUrl: "https://1.1.1.1/v1",
        apiKey: "new-key",
      }),
    ).resolves.toEqual({ success: true });
  });

  it("allows toggling isActive or priority without re-entering apiKey", async () => {
    await expect(
      adminCaller().updateAiProvider({
        id: 7,
        isActive: false,
      }),
    ).resolves.toEqual({ success: true });
  });

  it("refuses private addresses in validateApiKey without calling fetch", async () => {
    const result = await adminCaller().validateApiKey({
      provider: "custom",
      apiKey: "k",
      baseUrl: "http://169.254.169.254/v1",
      protocol: "openai",
    });
    expect(result.valid).toBe(false);
    expect(state.fetchCalls).toEqual([]);
  });
});

describe("call-time URL validation and redirect refusal across all model callers", () => {
  beforeEach(() => {
    state.fetchCalls = [];
    state.adminChatRoutes = null;
    resetCircuitBreakers();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        state.fetchCalls.push({
          url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
          headers: init?.headers as Record<string, string> | undefined,
          redirect: init?.redirect,
        });
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }),
    );
  });

  const stubRedirectErrorFetch = () =>
    vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      state.fetchCalls.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
        headers: init?.headers as Record<string, string> | undefined,
        redirect: init?.redirect,
      });
      if (init?.redirect === "error") {
        throw new TypeError("fetch failed: unexpected redirect");
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

  it("llm-router OpenAI-compatible caller refuses private/HTTP URLs before fetch and sets redirect: error", async () => {
    for (const bad of ["https://127.0.0.1/v1", "http://1.1.1.1/v1", "https://10.0.0.5/v1", "https://localhost/v1"]) {
      await expect(
        executeLlmChain(
          [{ slug: "custom", protocol: "openai", baseUrl: bad, apiKey: "k", model: "m", priority: 0 }],
          { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 32 },
        ),
      ).rejects.toThrow();
    }
    expect(state.fetchCalls).toEqual([]);

    vi.stubGlobal("fetch", stubRedirectErrorFetch());
    await expect(
      executeLlmChain(
        [{ slug: "custom", protocol: "openai", baseUrl: "https://1.1.1.1/v1", apiKey: "k", model: "m", priority: 0 }],
        { systemPrompt: "s", userPrompt: "u", maxOutputTokens: 32 },
      ),
    ).rejects.toThrow();
    expect(state.fetchCalls).toHaveLength(1);
    expect(state.fetchCalls[0]?.redirect).toBe("error");
  });

  it("anthropic-client refuses private/HTTP URLs before fetch and sets redirect: error", async () => {
    for (const bad of ["https://127.0.0.1", "http://1.1.1.1", "https://169.254.169.254"]) {
      await expect(
        callClaude({
          apiKey: `k-${bad}`,
          baseUrl: bad,
          model: "claude-haiku-4-5",
          messages: [{ role: "user", content: "hi" }],
          maxTokens: 32,
          timeoutMs: 2_000,
        }),
      ).rejects.toThrow();
    }
    expect(state.fetchCalls).toEqual([]);

    vi.stubGlobal("fetch", stubRedirectErrorFetch());
    await expect(
      callClaude({
        apiKey: "k-redirect",
        baseUrl: "https://1.1.1.1",
        model: "claude-haiku-4-5",
        messages: [{ role: "user", content: "hi" }],
        maxTokens: 32,
        timeoutMs: 2_000,
      }),
    ).rejects.toThrow();
    expect(state.fetchCalls).toHaveLength(1);
    expect(state.fetchCalls[0]?.redirect).toBe("error");
  });

  it("agent model caller refuses private/HTTP URLs before fetch and sets redirect: error", async () => {
    const stepInput = {
      tier: "pro" as const,
      system: "s",
      context: "c",
      items: [{ role: "user" as const, text: "hi" }],
      tools: [],
      maxOutputTokens: 64,
      cacheKey: "k",
      signal: new AbortController().signal,
    };

    for (const [protocol, bad] of [
      ["openai", "https://127.0.0.1/v1"],
      ["openai", "http://1.1.1.1/v1"],
      ["anthropic", "https://10.0.0.5/v1"],
    ] as const) {
      state.adminChatRoutes = [
        { slug: "custom", protocol, baseUrl: bad, apiKey: "k", model: "m", priority: 0, providerId: 1, suppressReasoning: false },
      ];
      await expect(agentModelStep(stepInput)).rejects.toThrow();
    }
    expect(state.fetchCalls).toEqual([]);

    vi.stubGlobal("fetch", stubRedirectErrorFetch());
    state.adminChatRoutes = [
      { slug: "custom", protocol: "openai", baseUrl: "https://1.1.1.1/v1", apiKey: "k", model: "m", priority: 0, providerId: 1, suppressReasoning: false },
    ];
    await expect(agentModelStep(stepInput)).rejects.toThrow();
    expect(state.fetchCalls).toHaveLength(1);
    expect(state.fetchCalls[0]?.redirect).toBe("error");
  });

  it("embedding-provider refuses private/HTTP URLs before fetch and sets redirect: error", async () => {
    const blocked = await embedTexts(["hello"], {
      dimensions: 64,
      task: "query",
      routes: [
        { slug: "o-priv", protocol: "openai", baseUrl: "https://127.0.0.1/v1", apiKey: "k1", model: "m1", providerId: 1 },
        { slug: "o-http", protocol: "openai", baseUrl: "http://1.1.1.1/v1", apiKey: "k2", model: "m2", providerId: 2 },
        { slug: "g-priv", protocol: "gemini", baseUrl: "https://10.0.0.5", apiKey: "k3", model: "gemini-embedding-2", providerId: 3 },
      ],
    });
    expect(blocked).toBeNull();
    expect(state.fetchCalls).toEqual([]);

    vi.stubGlobal("fetch", stubRedirectErrorFetch());
    const redirected = await embedTexts(["hello"], {
      dimensions: 64,
      task: "query",
      routes: [
        { slug: "o-pub", protocol: "openai", baseUrl: "https://1.1.1.1/v1", apiKey: "k4", model: "m4", providerId: 4 },
        { slug: "g-pub", protocol: "gemini", baseUrl: "https://1.1.1.1", apiKey: "k5", model: "gemini-embedding-2", providerId: 5 },
      ],
    });
    expect(redirected).toBeNull();
    expect(state.fetchCalls).toHaveLength(2);
    expect(state.fetchCalls.every((call) => call.redirect === "error")).toBe(true);
  });

  it("voice analyst provider caller refuses private/HTTP URLs before fetch and sets redirect: error", async () => {
    const stepInput = {
      system: "s",
      turns: [{ role: "user" as const, text: "hi" }],
      tools: [],
      level: "low" as const,
      signal: new AbortController().signal,
      maxOutputTokens: 64,
      tier: "pro" as const,
    };

    for (const [protocol, bad] of [
      ["openai", "https://127.0.0.1/v1"],
      ["openai", "http://1.1.1.1/v1"],
      ["anthropic", "https://10.0.0.5/v1"],
    ] as const) {
      state.adminChatRoutes = [
        { slug: "custom", protocol, baseUrl: bad, apiKey: "k", model: "m", priority: 0, providerId: 1, suppressReasoning: false },
      ];
      await expect(analystProviderStep(stepInput)).rejects.toThrow();
    }
    expect(state.fetchCalls).toEqual([]);

    vi.stubGlobal("fetch", stubRedirectErrorFetch());
    state.adminChatRoutes = [
      { slug: "custom", protocol: "openai", baseUrl: "https://1.1.1.1/v1", apiKey: "k", model: "m", priority: 0, providerId: 1, suppressReasoning: false },
    ];
    await expect(analystProviderStep(stepInput)).rejects.toThrow();
    expect(state.fetchCalls).toHaveLength(1);
    expect(state.fetchCalls[0]?.redirect).toBe("error");
  });
});
