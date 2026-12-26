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
  fetchCalls: [] as Array<{ url: string; headers?: Record<string, string> }>,
}));

vi.mock("../api/lib/ai-gateway", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/lib/ai-gateway")>();
  return {
    ...actual,
    invalidateAiConfig: vi.fn(async () => undefined),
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
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
        state.fetchCalls.push({ url: String(input), headers: init?.headers as Record<string, string> | undefined });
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
