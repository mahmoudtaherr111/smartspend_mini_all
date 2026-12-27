import { beforeEach, describe, expect, it, vi } from "vitest";

const { currentPeerIp } = vi.hoisted(() => ({
  currentPeerIp: { value: "198.51.100.42" },
}));

vi.mock("@hono/node-server/conninfo", () => ({
  getConnInfo: () => ({ remote: { address: currentPeerIp.value } }),
}));

vi.mock("./lib/redis-client", () => ({
  executeSlidingWindowRateLimit: vi.fn(async () => ({ allowed: true, remaining: 100, retryAfterMs: 0 })),
  releaseSlidingWindowHit: vi.fn(async () => {}),
  redisAnswers: vi.fn(async () => true),
  getRedis: () => null,
  getRedisClient: () => null,
}));

vi.mock("./lib/error-reporting", () => ({
  initErrorReporting: vi.fn(),
  captureException: vi.fn(),
}));

import { app } from "./boot";
import { STRICT_PUBLIC_LIMIT_MESSAGE } from "./middleware";

describe("GET /api/auth/google/callback IP rate limiting", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 429 on repeated callback requests from one IP before exchanging tokens with Google", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ access_token: "should-never-be-requested" }), { status: 200 }),
    );
    currentPeerIp.value = "198.51.100.42";

    // Exhaust the strict public IP limiter (300 hits / 15 min) from one IP.
    for (let i = 0; i < 300; i++) {
      const res = await app.request("/api/auth/google/callback");
      expect(res.status).toBe(400);
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // The 301st request from the same IP has a valid matching OAuth state cookie,
    // yet must be rejected with 429 before any token exchange with Google.
    const limited = await app.request("/api/auth/google/callback?code=valid-code&state=good-state", {
      headers: { cookie: "oauth_state=good-state" },
    });
    expect(limited.status).toBe(429);
    await expect(limited.json()).resolves.toEqual({ error: STRICT_PUBLIC_LIMIT_MESSAGE });
    expect(fetchSpy).not.toHaveBeenCalled();

    // A different client IP is still allowed past the rate limit.
    currentPeerIp.value = "198.51.100.99";
    const otherIp = await app.request("/api/auth/google/callback");
    expect(otherIp.status).toBe(400);
  });
});
