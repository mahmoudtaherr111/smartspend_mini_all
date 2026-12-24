/**
 * HTTP request logging, Nginx access-log format, tRPC POST query override, and Redis rate-limit fallback logging:
 * user-typed queries, search terms and phone numbers must never appear in server or proxy logs.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";

describe("request and proxy log privacy", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("never writes query-string inputs to the server log on a tRPC read, even when refused with 401", { timeout: 30_000 }, async () => {
    const written: string[] = [];
    vi.spyOn(console, "log").mockImplementation((...args) => {
      written.push(args.map(String).join(" "));
    });
    vi.spyOn(console, "info").mockImplementation((...args) => {
      written.push(args.map(String).join(" "));
    });
    vi.spyOn(console, "warn").mockImplementation((...args) => {
      written.push(args.map(String).join(" "));
    });

    const { app } = await import("../../api/boot");
    const marker = "SECRET_THERAPIST_MARKER_9911";
    const input = encodeURIComponent(JSON.stringify({ query: marker }));
    const res = await app.request(`http://localhost:5173/api/trpc/expense.searchTransactions?input=${input}`);
    expect(res.status).toBe(401);

    const combined = written.join("\n");
    expect(combined).not.toContain(marker);
    expect(combined).not.toContain(encodeURIComponent(marker));
    expect(combined).not.toContain("?input=");
  });

  it("accepts tRPC queries sent as POST with a JSON body so inputs stay out of URLs on proxies", async () => {
    const { app } = await import("../../api/boot");
    const res = await app.request("http://localhost:5173/api/trpc/expense.searchTransactions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "http://localhost:5173",
      },
      body: JSON.stringify({ query: "دكتور نفسي 500" }),
    });
    // Must reach auth check (401), never 405 METHOD_NOT_SUPPORTED.
    expect(res.status).toBe(401);
  });

  it("formats Nginx access logs with $uri instead of $request so query strings are never recorded", () => {
    const conf = readFileSync("docker/nginx/nginx.conf", "utf8");
    expect(conf).not.toContain('"$request"');
    expect(conf).toContain("$request_method $uri $server_protocol");
  });

  it("never prints the full rate-limit key (such as a phone number) when Redis falls back to memory", async () => {
    const warnings: string[] = [];
    vi.spyOn(console, "warn").mockImplementation((...args) => {
      warnings.push(args.map(String).join(" "));
    });

    const { env } = await import("../../api/lib/env");
    const prevEnv = env.NODE_ENV;
    const prevRedis = env.REDIS_URL;
    (env as { NODE_ENV: string }).NODE_ENV = "production";
    (env as { REDIS_URL: string | undefined }).REDIS_URL = undefined;
    try {
      vi.resetModules();
      const { executeSlidingWindowRateLimit } = await import("../../api/lib/redis-client");
      const phone = "01055559876";
      await executeSlidingWindowRateLimit(`otp-phone-min:${phone}`, 5, 60_000);
      expect(warnings.join("\n")).not.toContain(phone);
    } finally {
      (env as { NODE_ENV: string }).NODE_ENV = prevEnv;
      (env as { REDIS_URL: string | undefined }).REDIS_URL = prevRedis;
    }
  });
});
