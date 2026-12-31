// What breaks on the server or in the phone app reaches the error reporter: a request that throws, a line logged as an
// error (a failing job logs one), and a Dart error the app sends, none of them with content.
import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const sentry = vi.hoisted(() => {
  // The server's log is silent under test, and only a written line is reported.
  process.env.NODE_ENV = "development";
  process.env.SENTRY_DSN = "https://key@errors.invalid/1";
  process.env.DATABASE_URL = "mysql://nobody:nothing@127.0.0.1:1/nothing";
  return { captureException: vi.fn(), init: vi.fn() };
});

vi.mock("@sentry/node", () => sentry);
vi.mock("@sentry/profiling-node", () => ({ nodeProfilingIntegration: () => ({}) }));

import { trpcServer } from "@hono/trpc-server";
import { TRPCError } from "@trpc/server";
import { Hono } from "hono";
import { sign } from "hono/jwt";
import { clientReportRouter } from "../api/client-report-router";
import { env } from "../api/lib/env";
import { initErrorReporting } from "../api/lib/error-reporting";
import { createLogger } from "../api/lib/log";
import { reportRequestError } from "../api/lib/request-errors";
import { publicProcedure, router } from "../api/middleware";
import { DatabaseBusyError } from "../api/queries/limits";

beforeAll(() => initErrorReporting());
beforeEach(() => sentry.captureException.mockClear());

const app = new Hono();
app.use(
  "/api/trpc/*",
  trpcServer({
    router: router({
      broken: publicProcedure.query(() => {
        throw new Error("Table 'smartspend.wallets' doesn't exist");
      }),
      refused: publicProcedure.query(() => {
        throw new TRPCError({ code: "FORBIDDEN", message: "no" });
      }),
      stuck: publicProcedure.query(() => {
        // As Drizzle wraps what the connection throws.
        throw new Error("Failed query: update `expenses`", { cause: new DatabaseBusyError("statement") });
      }),
      stuckSave: publicProcedure.mutation(() => {
        throw new Error("Failed query: insert into `goals`", { cause: new DatabaseBusyError("statement") });
      }),
    }),
    createContext: async (opts) =>
      ({ user: { id: 7, type: "local" }, ip: "10.0.0.1", language: opts.req.headers.get("x-app-language") ?? "ar" }) as never,
    onError: reportRequestError as never,
  }),
);

describe("a request that fails on the server", () => {
  it("is reported once, with where and for whom", async () => {
    const response = await app.request("/api/trpc/broken", { headers: { "x-request-id": "abc123" } });
    expect(response.status).toBe(500);
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    const [error, context] = sentry.captureException.mock.calls[0];
    expect((error as Error).message).toContain("doesn't exist");
    expect(context.tags).toMatchObject({ path: "broken", userId: "7", userType: "local", requestId: "abc123", event: "trpc.request_failed" });
  });

  it("answers a database that did not finish with 503, in the app's language", async () => {
    for (const [language, message] of [
      ["ar", "السيرفر مش قادر يكمّل الطلب دلوقتي. جرّب تاني بعد شوية."],
      ["en", "The server can't finish this right now. Try again shortly."],
    ]) {
      const response = await app.request("/api/trpc/stuck", { headers: { "x-app-language": language } });
      // 503: the app keeps what was typed and sends it again.
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { message, data: { code: "SERVICE_UNAVAILABLE" } } });
    }
    expect(sentry.captureException.mock.calls.map((call) => call[1].tags.event)).toContain("database.busy");
  });

  it("never tells a change the database is still holding as not made", async () => {
    for (const [language, message] of [
      ["ar", "السيرفر اتأخر في الرد. بص الأول لو التغيير اتحفظ قبل ما تعيده."],
      ["en", "The server took too long to answer. Check whether the change was saved before you try again."],
    ]) {
      const response = await app.request("/api/trpc/stuckSave", {
        method: "POST",
        headers: { "x-app-language": language, "content-type": "application/json" },
      });
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { message } });
    }
  });

  it("says nothing about a refusal the server meant", async () => {
    expect((await app.request("/api/trpc/refused")).status).toBe(403);
    expect(sentry.captureException).not.toHaveBeenCalled();
  });
});

describe("an error the server logs", () => {
  it("reaches the reporter, as a failing job's does", () => {
    createLogger("jobs").error({ err: new Error("lock lost"), event: "job.failed", jobName: "data-retention-lifecycle" }, "A scheduled job failed");
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
    expect(sentry.captureException.mock.calls[0][1].tags).toMatchObject({ jobName: "data-retention-lifecycle", module: "jobs" });
    createLogger("jobs").warn({ event: "job.slow" }, "Slow");
    expect(sentry.captureException).toHaveBeenCalledTimes(1);
  });
});

describe("an error the phone app sends", () => {
  const caller = clientReportRouter.createCaller({ user: null, ip: "10.0.0.2" } as never);
  const report = {
    appVersion: "1.4.0",
    platform: "android" as const,
    screen: "/wallets/:id",
    error: "_TypeError",
    stack: [
      "#0      _WalletScreenState.build.<anonymous closure> (package:smartspend/src/features/wallets/wallet_screen.dart:40:12)",
      "#1      new _Future._complete (dart:async/future_impl.dart:5:3)",
      "You paid 350 EGP to Ahmed",
      "#2      Paid 350 to Ahmed Hassan (package:smartspend/x.dart:1:1)",
      "<asynchronous suspension>",
    ],
  };

  it("is reported with its frames and nothing else", async () => {
    await expect(caller.crash(report)).resolves.toEqual({ received: true });
    const [error, context] = sentry.captureException.mock.calls[0];
    expect((error as Error).name).toBe("App _TypeError");
    expect((error as Error).stack).toContain("at _WalletScreenState.build.<anonymous closure> (package:smartspend/src/features/wallets/wallet_screen.dart:40:12)");
    expect((error as Error).stack).toContain("at new _Future._complete");
    expect((error as Error).stack).not.toContain("Ahmed");
    expect(context.tags).toMatchObject({ screen: "/wallets/:id", appVersion: "1.4.0", platform: "android" });
  });

  it("is declared to the store, since it is tied to the person", () => {
    const manifest = readFileSync("mobile/app/ios/Runner/PrivacyInfo.xcprivacy", "utf8");
    expect(manifest).toContain("NSPrivacyCollectedDataTypeCrashData");
    expect(manifest).toContain("NSPrivacyCollectedDataTypeEmailAddress");
    expect(manifest).toContain("NSPrivacyCollectedDataTypePhotosorVideos");
    expect(manifest).toContain("NSPrivacyCollectedDataTypeEmailsOrTextMessages");
    expect(manifest).toContain("NSPrivacyCollectedDataTypeOtherUserContent");
  });

  it("refuses an address with values, or a message in place of the class", async () => {
    await expect(caller.crash({ ...report, screen: "/wallets/12" })).rejects.toThrow();
    await expect(caller.crash({ ...report, error: "Exception: balance is 500.00" })).rejects.toThrow();
  });

  it("stops listening to one address that keeps sending", async () => {
    const loop = clientReportRouter.createCaller({ user: null, ip: "10.0.0.3" } as never);
    for (let sent = 0; sent < 30; sent++) await loop.crash(report);
    await expect(loop.crash(report)).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
  });
});

describe("a signed-in request while the database cannot be reached", () => {
  // Nothing listens on the port the tests' DATABASE_URL names here.
  const token = () =>
    sign({ userId: 7, userType: "local", exp: Math.floor(Date.now() / 1000) + 600 }, env.JWT_SECRET, "HS256");

  it("is told to try again, never that it is signed out", { timeout: 30_000 }, async () => {
    const { app: server } = await import("../api/boot");
    const headers = { authorization: `Bearer ${await token()}`, "x-app-language": "en" };
    for (const procedure of ["localAuth.me", "auth.me", "expense.list"]) {
      const response = await server.request(`http://localhost:5173/api/trpc/${procedure}`, { headers });
      expect(response.status, procedure).toBe(503);
      expect(await response.json()).toMatchObject({
        error: { message: "The server can't finish this right now. Try again shortly.", data: { code: "SERVICE_UNAVAILABLE" } },
      });
    }
    const chat = await server.request("http://localhost:5173/api/chat/stream", {
      method: "POST",
      headers: { ...headers, "content-type": "application/json", origin: "http://localhost:5173" },
      body: JSON.stringify({ message: "x" }),
    });
    expect(chat.status).toBe(503);
    expect(await chat.json()).toMatchObject({ error: { code: "SERVICE_UNAVAILABLE" } });
    expect(sentry.captureException.mock.calls.map((call) => call[1].tags.event)).toContain("auth.session_lookup_failed");
  });

  it("is signed out by a token that was never one, without asking the database", async () => {
    const { createContext } = await import("../api/context");
    const context = await createContext(new Request("http://localhost/x", { headers: { authorization: "Bearer not-a-token" } }));
    expect(context.user).toBeNull();
  });
});

describe("the server's own tRPC endpoint", () => {
  it("reports a procedure that fails because the database is gone", { timeout: 30_000 }, async () => {
    // Nothing listens on the port the tests' DATABASE_URL names here, so reading the settings fails.
    const { app: server } = await import("../api/boot");
    const response = await server.request("http://localhost:5173/api/trpc/appConfig.get");
    expect(response.status).toBe(500);
    const reported = sentry.captureException.mock.calls.map((call) => call[1].tags);
    expect(reported).toContainEqual(expect.objectContaining({ path: "appConfig.get", event: "trpc.request_failed" }));
  });
});
