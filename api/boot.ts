import "dotenv/config";
import { translateText } from "./lib/messages/translate";
import { Hono, type Context as HonoContext } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { compress } from "hono/compress";
import { HTTPException } from "hono/http-exception";
import { TRPCError } from "@trpc/server";
import { builtIndexScriptHashes, httpsRedirect, securityHeaders } from "./lib/security-headers";
import { trpcServer } from "@hono/trpc-server";
import { appRouter } from "./router";
import { completeGoogleOAuthCallback } from "./auth-router";
import { createContext } from "./context";
import { getClientIp } from "./lib/get-client-ip";
import { STRICT_PUBLIC_LIMIT_MESSAGE, strictPublicIpLimiter } from "./middleware";
import { createVoiceAppCalls as createAppCallsForAgent, unifiedUser as agentUser } from "./services/voice/app-calls";
import { registerAgentApp } from "./services/agent/app";
import { env } from "./lib/env";
import { createHmac, timingSafeEqual } from "crypto";
import { hasValidSignature, parseWebhook, subscriptionChallenge } from "./lib/whatsapp/webhook";
import { grantProSubscription } from "./lib/subscription-service";
import { buildGoogleAuthorizationUrl, createOAuthState } from "./auth-router";
import { SESSION_SECONDS } from "./local-auth-utils";
import {
  getBillingPlan,
  hasExactPlanAmount,
  isBillingPlan,
} from "../contracts/plans";
import cron from "node-cron";
import { createOriginPolicy } from "./lib/origin-policy";
import { applyOriginSecurity } from "./lib/http-origin-security";
import { isIpInAllowlist } from "./lib/proxy-list";
import { databaseAnswers, db, migrationsReady } from "./queries/connection";
import { redisAnswers } from "./lib/redis-client";
import { authChallenges } from "../db/schema";
import { lt } from "drizzle-orm";
import { installProviderHealthReporter } from "./lib/provider-health";
import { installPromptCache } from "./lib/prompt-cache";
import { refreshGatewayCache } from "./lib/ai-gateway";
import { purgeExpiredPhoneChallenges } from "./services/phone-challenge";
import { purgeExpiredSessions } from "./lib/access-control";
import { createLogger } from "./lib/log";
import { initErrorReporting } from "./lib/error-reporting";
import { reportRequestError } from "./lib/request-errors";
import { startHttpServer } from "./lib/http-server";
import {
  seedDefaultTemplates,
  checkAndTriggerSmartActivityNotifications,
} from "./notification-engine";
import { catchUpMissedJobs, registerJobSchedule } from "./services/job-runs";
import { watchOperations } from "./services/admin-alerts";
import { finishScheduledJobs, withScheduledJobLock } from "./services/scheduler-lock";
import { syncCaptureSeed } from "./lib/capture/catalog";
import { registerPublicPages } from "./public-pages";
import { registerCaptureRoutes } from "./capture-v1-routes";
import { runMonthlyReportJob } from "./jobs/monthly-report-job";
import { runMonthlyBehaviorJob } from "./jobs/monthly-behavior-job";
import { runRollupReconciliationJob } from "./jobs/rollup-reconciliation-job";
import { runDataRetentionJob } from "./jobs/data-retention-job";
import { runCashflowCutoverJob } from "./jobs/cashflow-cutover-job";
import { runSubscriptionExpiryJob, runRenewalReminders } from "./jobs/subscription-expiry-job";

function directPeerAddress(c: HonoContext): string | undefined {
  try {
    return getConnInfo(c).remote.address;
  } catch {
    // Non-Node adapters may not expose connection metadata. In that case
    // getClientIp refuses forwarded headers and uses its safe fallback.
    return undefined;
  }
}

initErrorReporting();


// The chat and WhatsApp assistant parses and writes through the app's own procedures, like the call.
registerAgentApp(createAppCallsForAgent(appRouter), async (identity) =>
  appRouter.createCaller({ user: await agentUser(identity), req: new Request("http://internal/agent"), ip: "agent" }),
);
const paymobLog = createLogger("paymob-webhook");
const whatsappWebhookLog = createLogger("whatsapp-webhook");
const storeBillingLog = createLogger("store-billing");
const jobLog = createLogger("jobs");

const cronsEnabled = env.ENABLE_CRONS === "true";
const jobRunners = new Map<string, () => Promise<unknown>>();

function scheduleProtectedJob(
  expression: string,
  jobName: string,
  task: () => Promise<unknown>,
) {
  // Every process knows the schedule, so the console can say what should have run whichever process answers it.
  registerJobSchedule(jobName, expression);
  jobRunners.set(jobName, task);
  if (!cronsEnabled) return;
  // The hours below are Cairo business time (golden rule 6), not the server's clock.
  cron.schedule(
    expression,
    () =>
      withScheduledJobLock(jobName, task).catch((err) => {
        jobLog.error({ err, event: "job.failed", jobName }, "A scheduled job failed");
      }),
    { timezone: env.APP_TIMEZONE, name: jobName },
  );
}

if (cronsEnabled) {
  void withScheduledJobLock("seed-default-templates", async () => {
    await seedDefaultTemplates();
  }).catch((err) =>
    console.error("[Boot] Failed to seed notification templates:", err),
  );
  // The banks, wallets and subscriptions the capture catalog ships with; rows an admin edited stay as they are.
  void withScheduledJobLock("seed-capture-catalog", async () => {
    await syncCaptureSeed();
    // Then the services' real logos: on a new server, or after a redeploy lost files kept on the server's own disk.
    const { refreshMissingBrandLogos } = await import("./lib/capture/brand-logos");
    await refreshMissingBrandLogos();
  }).catch((err) => createLogger("boot").error({ err, event: "capture.seed.failed" }, "Capture catalog seed failed"));
  // The ledger's two-kind cutover runs at once on a new database, so capture records from the first message.
  // Its own lock name: the migration and the activation hold their own row and flag locks either way.
  void withScheduledJobLock("cashflow-cutover-at-boot", async () => {
    await runCashflowCutoverJob();
  }).catch((err) => createLogger("boot").error({ err, event: "cashflow.cutover_failed" }, "Cashflow cutover failed"));
} else {
  console.info(
    "[Boot] Background jobs disabled; set ENABLE_CRONS=true on one or more replicas.",
  );
}

// Cron job to clean up sessions and expiring WebAuthn challenges daily.
// Late or failing jobs and failing server checks reach the admins in the app, each once per quiet period.
scheduleProtectedJob("*/15 * * * *", "ops-watch", async () => {
  await watchOperations();
});

scheduleProtectedJob("0 0 * * *", "daily-auth-cleanup", async () => {
  const now = new Date();
  await Promise.all([
    purgeExpiredSessions(now),
    db.delete(authChallenges).where(lt(authChallenges.expiresAt, now)),
    purgeExpiredPhoneChallenges(now),
  ]);
  console.log("[Cron] Cleaned expired sessions, WebAuthn challenges and phone challenges");
});

// Cron job for processing scheduled and event-based notifications
scheduleProtectedJob(
  "* * * * *",
  "scheduled-notifications",
  async () => {
    const { processNotificationSends } = await import("./services/notification-sends");
    await processNotificationSends();
  },
);

// Coaching reminders the user asked for: each delivered once as an in-app notification, in the transaction that marks
// it sent (api/services/coach/plans.ts#deliverDueReminders), so a restart or a second replica sends nothing twice.
scheduleProtectedJob("*/5 * * * *", "coaching-reminders", async () => {
  const { deliverDueReminders } = await import("./services/coach/plans");
  return deliverDueReminders();
});

// Commitment reminders (docs/decisions/0051-commitments-ecosystem.md): days before a due date, on it, the day after and
// weekly while unpaid; one row per date, stage and channel is claimed before sending, so nothing goes out twice.
scheduleProtectedJob("*/5 * * * *", "commitment-reminders", async () => {
  const { deliverCommitmentReminders } = await import("./services/coach/reminders");
  return deliverCommitmentReminders();
});

// The same durable commitment worker for typed and captured payments.
scheduleProtectedJob("*/10 * * * *", "commitment-match-sweep", async () => {
  const { sweepLedgerCommitmentJobs } = await import("./services/coach/reminders");
  await sweepLedgerCommitmentJobs();
});

// The real logos of known services, fetched from each one's own store listing or site (decision 0051): the ones
// still missing (a failed try waits a week) and those older than 90 days.
scheduleProtectedJob("23 4 * * *", "brand-logos", async () => {
  const { refreshMissingBrandLogos } = await import("./lib/capture/brand-logos");
  await refreshMissingBrandLogos();
});

// Captured messages waiting for the model that no request's wake picked up: a restart, or a lease that ran out
// (decision 0031). The request that queued one normally reads it within seconds.
// WhatsApp messages queued in whatsapp_messages: sent, retried or given up (decision 0038). Nothing to do until the
// owner sets the Cloud API token and number.
scheduleProtectedJob("* * * * *", "whatsapp-outbox", async () => {
  const { processOutbox } = await import("./lib/whatsapp/outbox");
  await processOutbox();
});

// Until the ledger's cutover is active (decision 0049): a no-op afterwards.
scheduleProtectedJob("*/10 * * * *", "cashflow-cutover", async () => {
  await runCashflowCutoverJob();
});

scheduleProtectedJob("* * * * *", "capture-ai-sweep", async () => {
  const { drainCaptureModel } = await import("./lib/capture/ai-queue");
  await drainCaptureModel(100);
  const { checkModelQueue } = await import("./lib/capture/operations");
  await checkModelQueue();
});

// A phone that stopped reporting for two days: its user is told once, in the app (decision 0034).
scheduleProtectedJob("0 11 * * *", "capture-silent-devices", async () => {
  const { runSilentDevices } = await import("./lib/capture/care");
  return runSilentDevices();
});

// A bank whose recordings on their own are taken back too often is asked about again (decision 0032).
scheduleProtectedJob("*/15 * * * *", "capture-breaker", async () => {
  const { runCaptureBreaker } = await import("./lib/capture/operations");
  await runCaptureBreaker();
});

// Stored rows move to the current category taxonomy in bounded batches; once a run finds nothing the job
// stops reading the ledger until the rules change (docs/decisions/0008-money-movements-and-taxonomy.md).
scheduleProtectedJob("*/30 * * * *", "taxonomy-migration", async () => {
  const { runScheduledTaxonomyMigration } = await import("./jobs/taxonomy-migration-job");
  await runScheduledTaxonomyMigration();
});

// Live calls whose summary did not happen when they ended: tried again while their words are still in Redis.
// Memories that have no vector for the current embedding model yet (older ones, or after the admin changes the model):
// a few at a time, so a free-tier key's per-minute limit is never the one a user's search hits.
// WhatsApp messages a restart or a failed batch left waiting (decision 0078); new ones are handled as they arrive.
scheduleProtectedJob("* * * * *", "whatsapp-inbound", async () => {
  const { sweepWhatsAppInbound } = await import("./services/agent/channels/whatsapp");
  await sweepWhatsAppInbound();
});

scheduleProtectedJob("*/20 * * * *", "memory-embedding-backfill", async () => {
  const { backfillMemoryEmbeddings } = await import("./services/ai-memory");
  return backfillMemoryEmbeddings({ limit: 40 });
});

scheduleProtectedJob("*/10 * * * *", "voice-call-memory", async () => {
  const { sweepCallMemories } = await import("./services/voice/post-call");
  await sweepCallMemories();
});

// Calls no server holds any more (a crash, a deploy): ended, and their checkpointed cost given to the AI ledger.
scheduleProtectedJob("*/5 * * * *", "voice-abandoned-calls", async () => {
  const { closeAbandonedCalls } = await import("./services/voice/gateway/persistence");
  await closeAbandonedCalls(null);
});

// Entries saved without asking that people then changed: the admins hear of it when it happens too often.
scheduleProtectedJob("17 * * * *", "auto-save-watch", async () => {
  const { watchAutoSave } = await import("./services/recording/auto-save-watch");
  await watchAutoSave();
});

// The call lines, every minute (decision 0087): peaks for the admin, a free line for who waits, alerts when lines are short.
scheduleProtectedJob("* * * * *", "voice-line-watch", async () => {
  const { watchLines } = await import("./services/voice/gateway/line-watch");
  await watchLines();
});

// The nightly pass over users' memory (api/services/ai-memory/consolidation.ts): expire, close, merge, move payday and
// income to the profile, fold old calls into monthly digests, hold the caps, delete what is long gone. It ticks every
// hour and runs in the Cairo hour the admin sets (memory_consolidation_hour, 3 by default), so the time needs no deploy.
scheduleProtectedJob("10 * * * *", "memory-consolidation", async () => {
  const { runMemoryConsolidation } = await import("./services/ai-memory/consolidation");
  return runMemoryConsolidation();
});

// Daily smart inactivity and conversion notifications spread over 20:00–21:59 Cairo time by account id.
scheduleProtectedJob("* 20-21 * * *", "smart-activity-notifications", async () => {
  return checkAndTriggerSmartActivityNotifications(new Date(), { spread: true });
});

// Hourly: each person's report goes out the day their own month closes, at the console's hour (decision 0079).
scheduleProtectedJob("5 * * * *", "monthly-report-generation", async () => {
  return runMonthlyReportJob();
});

// Hourly: a year of a paid plan is reported on its anniversary (decision 0079).
scheduleProtectedJob("15 * * * *", "yearly-report", async () => {
  const { runYearlyReportJob } = await import("./jobs/yearly-report-job");
  return runYearlyReportJob();
});

// Monthly behavior snapshot generation (1st of month at 1:00 AM Cairo).
scheduleProtectedJob("0 1 1 * *", "monthly-behavior-snapshots", async () => {
  return runMonthlyBehaviorJob();
});

// Nightly Rollup Reconciliation (Nightly at 4:00 AM Cairo).
scheduleProtectedJob("0 4 * * *", "nightly-rollup-reconciliation", async () => {
  return runRollupReconciliationJob();
});

// Declarative Data Retention & Pruning Lifecycle (Daily at 5:00 AM Cairo).
scheduleProtectedJob("0 5 * * *", "data-retention-lifecycle", async () => {
  return runDataRetentionJob();
});

// Subscriptions whose period ended: the store is asked first (every hour), and the reminders before an end (daily).
scheduleProtectedJob("20 * * * *", "subscription-expiry", async () => {
  return runSubscriptionExpiryJob();
});
scheduleProtectedJob("0 6 * * *", "renewal-reminders", async () => {
  return runRenewalReminders();
});

// Check for fixed-schedule jobs whose latest fire time was missed while the process was down, once at boot and hourly.
scheduleProtectedJob("7 * * * *", "job-catch-up", async () => {
  return catchUpMissedJobs(new Date(), jobRunners, withScheduledJobLock);
});
if (cronsEnabled) {
  void withScheduledJobLock("job-catch-up", () =>
    catchUpMissedJobs(new Date(), jobRunners, withScheduledJobLock),
  ).catch((err) => {
    jobLog.error({ err, event: "job.catch_up_failed" }, "Startup job catch-up failed");
  });
}

// Boot-time Redis health check (non-blocking — logs warning if unavailable)
import { getRedisClient, getCacheRuntimeStatus } from "./lib/redis-client";
(async () => {
  try {
    const client = await getRedisClient();
    const status = getCacheRuntimeStatus();
    if (client) {
      console.log(`✅ [Boot] Redis connected (backend: ${status.backend})`);
    } else if (status.memoryFallbackAllowed) {
      console.warn(
        `⚠️ [Boot] Redis unavailable — using in-memory cache fallback (backend: ${status.backend})`,
      );
    } else {
      console.warn(
        `❌ [Boot] Redis unavailable and memory fallback disabled. Voice calls will NOT work.`,
      );
    }
  } catch (err) {
    console.warn(
      `❌ [Boot] Redis health check failed:`,
      err instanceof Error ? err.message : err,
    );
  }
})();

installProviderHealthReporter();
installPromptCache();

// Loading the providers is what moves their keys to the current secret (api/lib/provider-key-crypto.ts), so
// doing it at boot makes a deploy with a new AI_GATEWAY_SECRET enough, without waiting for a model call.
if (env.NODE_ENV !== "test") {
  void refreshGatewayCache();
}

const app = new Hono();

// ─── CORS: supports monorepo mode (APP_URL) and separate-deploy mode (FRONTEND_URL) ───
const originPolicy = createOriginPolicy(env);
export const allowedOrigins = originPolicy.webOrigins;
export const isAllowedWebSocketOrigin = originPolicy.isAllowedWebSocketOrigin;

const allowedRedirectHosts = new Set(
  originPolicy.webOrigins.flatMap((origin) => {
    const parsed = new URL(origin);
    const host = parsed.host.toLowerCase();
    const hostname = parsed.hostname.toLowerCase();
    return host === hostname ? [host] : [host, hostname];
  }),
);

// HTTPS redirection and security headers come from api/lib/security-headers.ts, which
// tests/security/r7-security-headers.test.ts exercises. Logging and compression run between them.
const isProduction = env.NODE_ENV === "production";
app.use("*", httpsRedirect(isProduction, allowedRedirectHosts));

const httpLog = createLogger("http");
app.use("*", async (c, next) => {
  const startedAt = Date.now();
  await next();
  // Log only the route path without its query string so search terms and inputs never reach server logs.
  const path = c.req.path.split("?")[0];
  httpLog.info(
    { event: "http.request", method: c.req.method, path, status: c.res.status, durationMs: Date.now() - startedAt },
    "HTTP request",
  );
});
app.use("*", compress());

// The built page's inline scripts are allowed by hash, read once: a deploy starts a new process.
const indexScriptHashes = isProduction ? builtIndexScriptHashes() : [];
if (isProduction && indexScriptHashes.length === 0) {
  // Right for the API deployed alone; for the full app it means the theme script before first paint is blocked.
  createLogger("boot").warn(
    { event: "csp.no_inline_scripts" },
    "No inline scripts found in dist/public/index.html: the content security policy allows none. Expected only when the web app is hosted elsewhere.",
  );
}
app.use("*", securityHeaders(isProduction, indexScriptHashes));

let warnedAboutUntrustedProxy = false;
if (env.NODE_ENV === "production" && env.TRUST_PROXY !== "true") {
  console.warn(
    "[Boot] TRUST_PROXY is disabled. If this deployment is behind nginx/Cloudflare, set TRUST_PROXY=true or IP rate limits will see the proxy address.",
  );
}
app.use("*", async (c, next) => {
  if (
    env.NODE_ENV === "production" &&
    env.TRUST_PROXY !== "true" &&
    !warnedAboutUntrustedProxy &&
    (c.req.header("x-forwarded-for") ||
      c.req.header("x-real-ip") ||
      c.req.header("cf-connecting-ip"))
  ) {
    warnedAboutUntrustedProxy = true;
    console.error(
      "[Security] Forwarded client-IP headers detected while TRUST_PROXY is disabled. Configure trusted proxy forwarding before relying on per-IP limits.",
    );
  }
  await next();
});

// ─── CORS: supports monorepo mode (APP_URL) and separate-deploy mode (FRONTEND_URL) ───
applyOriginSecurity(app, originPolicy);

// When ADMIN_ALLOWED_IPS is set, the console itself is reachable only from those addresses or a private tunnel.
const guardAdminConsoleNetwork = async (c: HonoContext, next: () => Promise<void>) => {
  if (!isIpInAllowlist(getClientIp(c.req, directPeerAddress(c)), env.ADMIN_ALLOWED_IPS)) {
    return c.json({ error: "Forbidden" }, 403);
  }
  return next();
};
app.use("/admin", guardAdminConsoleNetwork);
app.use("/admin/*", guardAdminConsoleNetwork);

// Error handling
app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  // Signing a request in outside tRPC (the streamed chat) could not reach the database: the same "try again".
  if (err instanceof TRPCError && err.code === "SERVICE_UNAVAILABLE") {
    return c.json({ error: { code: err.code, message: err.message } }, 503);
  }
  // Through the logger, which writes an error without the values it carries (golden rule 10).
  createLogger("http").error({ err, event: "http.unhandled_error", method: c.req.method, path: c.req.path }, "Unhandled route error");
  const isProd = env.NODE_ENV === "production";
  const message = isProd
    ? "حدث خطأ داخلي في الخادم. برجاء المحاولة لاحقاً."
    : err.message || "Internal Server Error";
  return c.json({ error: message }, 500);
});

// The built index.html does not change while the process runs (a deploy starts a new one), so it is read once.
let indexHtml: Promise<string> | null = null;

app.notFound(async (c) => {
  if (env.NODE_ENV === "production" && c.req.path.startsWith("/admin/")) {
    // Every console route opens the console's page, which routes on its own.
    try {
      const fs = await import("fs");
      const path = await import("path");
      c.header("Cache-Control", "no-store");
      c.header("X-Robots-Tag", "noindex, nofollow");
      return c.html(await fs.promises.readFile(path.resolve("./dist/admin/index.html"), "utf-8"));
    } catch {
      return c.json({ error: "Not Found" }, 404);
    }
  }
  if (env.NODE_ENV === "production" && env.SERVE_WEB_APP === "true" && !c.req.path.startsWith("/api/")) {
    try {
      if (!indexHtml) {
        const fs = await import("fs");
        const path = await import("path");
        indexHtml = fs.promises.readFile(path.resolve("./dist/public/index.html"), "utf-8");
        indexHtml.catch(() => {
          indexHtml = null;
        });
      }
      const html = await indexHtml;
      c.header("Cache-Control", "public, max-age=0, must-revalidate");
      return c.html(html);
    } catch (e) {
      console.error("Failed to serve index.html fallback", e);
    }
  }
  console.warn("404 Not Found:", c.req.url);
  return c.json({ error: "Not Found" }, 404);
});

/** A path on this site to land on after signing in; anything else (another host, a protocol-relative URL) is ignored. */
function safeReturnPath(value: string | undefined): string | null {
  if (!value) return null;
  return /^\/admin\/[\w\-/]*$/.test(value) || /^\/delete-account(\?lang=en)?$/.test(value) ? value : null;
}

function readCookie(
  cookieHeader: string | undefined,
  name: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : undefined;
}

function secureCookieSuffix(origin?: string) {
  return env.NODE_ENV === "production" || origin?.startsWith("https://")
    ? "; Secure"
    : "";
}

function stateMatches(
  expected: string | undefined,
  received: string | undefined,
): boolean {
  if (!expected || !received) return false;
  const expectedBuffer = Buffer.from(expected);
  const receivedBuffer = Buffer.from(received);
  return (
    expectedBuffer.length === receivedBuffer.length &&
    timingSafeEqual(expectedBuffer, receivedBuffer)
  );
}

// State is established in a browser navigation so its HttpOnly cookie is
// present on the callback. This prevents OAuth login-CSRF account swapping.
app.get("/api/auth/google/start", (c) => {
  const state = createOAuthState();
  const host = c.req.header("x-forwarded-host") || c.req.header("host");
  const proto =
    c.req.header("x-forwarded-proto") ||
    new URL(c.req.url).protocol.slice(0, -1);
  const requestOrigin = `${proto}://${host}`;
  if (!originPolicy.isAllowedWebOrigin(requestOrigin)) {
    return c.json({ error: "عنوان تسجيل الدخول غير مسموح به" }, 403);
  }
  const dynamicRedirectUri = `${requestOrigin}/api/auth/google/callback`;
  const googleUrl = buildGoogleAuthorizationUrl(state, dynamicRedirectUri);
  const next = safeReturnPath(c.req.query("next"));
  if (!googleUrl)
    return c.json({ error: "Google OAuth is not configured" }, 503);
  c.header(
    "Set-Cookie",
    `oauth_state=${encodeURIComponent(state)}; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=600${secureCookieSuffix(requestOrigin)}`,
  );
  if (dynamicRedirectUri) {
    c.header(
      "Set-Cookie",
      `oauth_redirect_uri=${encodeURIComponent(dynamicRedirectUri)}; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=600${secureCookieSuffix(requestOrigin)}`,
      { append: true },
    );
  }
  if (next) {
    c.header(
      "Set-Cookie",
      `oauth_next=${encodeURIComponent(next)}; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=600${secureCookieSuffix(dynamicRedirectUri)}`,
      { append: true },
    );
  }
  return c.redirect(googleUrl);
});

// Google OAuth callback (server-side redirect)
app.get("/api/auth/google/callback", async (c) => {
  const ip = getClientIp(c.req, directPeerAddress(c));
  try {
    await strictPublicIpLimiter.hit(`strict:${ip}`, STRICT_PUBLIC_LIMIT_MESSAGE);
  } catch (error) {
    if (error instanceof TRPCError && error.code === "TOO_MANY_REQUESTS") {
      return c.json({ error: error.message }, 429);
    }
    throw error;
  }

  const code = c.req.query("code");
  if (!code) return c.json({ error: "No code provided" }, 400);
  const stateCookie = readCookie(c.req.header("cookie"), "oauth_state");
  if (!stateMatches(stateCookie, c.req.query("state"))) {
    console.warn("Google OAuth callback rejected due to invalid state");
    return c.redirect(`/login?error=auth_failed`);
  }

  const redirectUriCookie = readCookie(
    c.req.header("cookie"),
    "oauth_redirect_uri",
  );

  try {
    const result = await completeGoogleOAuthCallback(
      {
        code,
        redirectUri: redirectUriCookie,
        state: c.req.query("state"),
      },
      await createContext({ req: c.req, directIp: directPeerAddress(c) }),
    );

    // Set cookie and redirect to frontend
    c.header(
      "Set-Cookie",
      `${result.accountType === "local" ? "smartspend_token" : "google_session"}=${result.token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_SECONDS}${secureCookieSuffix(redirectUriCookie)}`,
    );
    c.header(
      "Set-Cookie",
      `oauth_state=; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=0${secureCookieSuffix(redirectUriCookie)}`,
      { append: true },
    );
    c.header(
      "Set-Cookie",
      `oauth_redirect_uri=; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=0${secureCookieSuffix(redirectUriCookie)}`,
      { append: true },
    );
    const next = safeReturnPath(readCookie(c.req.header("cookie"), "oauth_next"));
    c.header(
      "Set-Cookie",
      `oauth_next=; HttpOnly; SameSite=Lax; Path=/api/auth/google; Max-Age=0${secureCookieSuffix(redirectUriCookie)}`,
      { append: true },
    );
    return c.redirect(next ?? `/dashboard`);
  } catch (error) {
    const next = safeReturnPath(readCookie(c.req.header("cookie"), "oauth_next"));
    return c.redirect(next ?? `/login?error=auth_failed`);
  }
});

// tRPC endpoint
app.use(
  "/api/trpc/*",
  trpcServer({
    router: appRouter,
    allowMethodOverride: true,
    createContext: async (opts, c) =>
      createContext({ ...opts, directIp: directPeerAddress(c) }),
    onError: reportRequestError,
  }),
);

// ─── The chat's answers as they are written (server-sent events, decision 0077) ───
app.post("/api/chat/stream", async (c) => {
  const ctx = await createContext({ req: c.req.raw, directIp: directPeerAddress(c) });
  if (!ctx.user) return c.json({ error: { code: "UNAUTHORIZED", message: translateText("سجّل دخولك الأول.", ctx.language ?? "ar") } }, 401);
  const { streamChatTurn } = await import("./services/agent/channels/chat-stream");
  return streamChatTurn(c, ctx.user, await c.req.json().catch(() => null), ctx.language ?? "ar");
});

// ─── Streamed admin export of every user account (CSV or JSON) ───
app.post("/api/admin/export/users", async (c) => {
  const ctx = await createContext({ req: c.req.raw, directIp: directPeerAddress(c) });
  const { streamAdminUsersExport } = await import("./export-router");
  return streamAdminUsersExport(c, ctx);
});

// ─── Captured bank and wallet notifications from phones, with a device token (decision 0028) ───
registerCaptureRoutes(app);

// ─── The privacy policy, the terms and deleting an account without the app ───
registerPublicPages(app, directPeerAddress);

const PAYMOB_MAX_BODY_BYTES = 64 * 1024;
const PAYMOB_HMAC_HEX = /^[0-9a-f]{128}$/i;

async function readBoundedText(req: Request, maxBytes: number): Promise<string | null> {
  if (!req.body) return "";
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, total).toString("utf8");
}

app.post("/api/webhooks/paymob", async (c) => {
  const contentLength = Number(c.req.header("content-length") || "0");
  if (Number.isFinite(contentLength) && contentLength > PAYMOB_MAX_BODY_BYTES) {
    return c.json({ error: "Payload too large" }, 413);
  }
  const hmacParam = c.req.query("hmac");
  const raw = await readBoundedText(c.req.raw, PAYMOB_MAX_BODY_BYTES);
  if (raw === null) {
    return c.json({ error: "Payload too large" }, 413);
  }
  let parsed: any = {};
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    parsed = { raw };
  }
  // The callback carries the payer's card metadata and billing details. Log what identifies the transaction,
  // never the object: rule 10, and a webhook log is exactly where card data should not collect.
  paymobLog.info(
    {
      event: "paymob.webhook.received",
      transactionId: parsed?.obj?.id ?? null,
      success: parsed?.obj?.success ?? null,
      pending: parsed?.obj?.pending ?? null,
      amountCents: parsed?.obj?.amount_cents ?? null,
      signed: Boolean(hmacParam),
    },
    "Paymob callback received",
  );

  // A callback is believed only when this server can check its signature, in every environment: an unsigned one
  // would grant whatever plan its body names. Without the secret nothing can be checked, so nothing is accepted.
  const secret = env.PAYMOB_HMAC_SECRET;
  if (!secret) {
    paymobLog.error(
      { event: "paymob.webhook.unconfigured" },
      "Paymob callback rejected: PAYMOB_HMAC_SECRET is not configured",
    );
    return c.json({ error: "Webhook verification is unavailable" }, 503);
  }
  if (!hmacParam || !PAYMOB_HMAC_HEX.test(hmacParam)) {
    paymobLog.warn({ event: "paymob.webhook.unsigned" }, "Paymob callback rejected: missing or malformed signature");
    return c.json({ error: "Invalid signature" }, 401);
  }
  const obj = parsed.obj;
  if (!obj) {
    return c.json({ error: "Invalid payload: obj missing" }, 400);
  }

  // Concatenate standard Paymob HMAC fields in exact order
  const fields = [
    obj.amount_cents,
    obj.created_at,
    obj.currency,
    obj.error_occured,
    obj.has_parent_transaction,
    obj.id,
    obj.integration_id,
    obj.is_3d_secure,
    obj.is_auth,
    obj.is_capture,
    obj.is_voided,
    obj.is_refunded,
    obj.owner,
    obj.pending,
    obj.source_data?.pan,
    obj.source_data?.sub_type,
    obj.source_data?.type,
    obj.success,
  ];

  // Convert values to strings matching Paymob's serialization
  const hmacSource = fields
    .map((val) => {
      if (val === undefined || val === null) return "";
      if (typeof val === "boolean") return val ? "true" : "false";
      return String(val);
    })
    .join("");

  const calculatedHmac = createHmac("sha512", secret)
    .update(hmacSource)
    .digest("hex");
  const calculatedBuffer = Buffer.from(calculatedHmac, "hex");
  const receivedBuffer = Buffer.from(hmacParam, "hex");
  if (
    calculatedBuffer.length !== receivedBuffer.length ||
    !timingSafeEqual(calculatedBuffer, receivedBuffer)
  ) {
    paymobLog.warn({ event: "paymob.webhook.bad_signature" }, "Paymob callback rejected: signature mismatch");
    return c.json({ error: "Invalid signature" }, 401);
  }

  // Handle settled, non-voided, non-refunded EGP transaction only
  if (
    obj.success === true &&
    obj.pending === false &&
    obj.is_voided !== true &&
    obj.is_refunded !== true &&
    obj.error_occured !== true &&
    String(obj.currency ?? "").toUpperCase() === "EGP"
  ) {
    const extraData =
      obj.payment_key_claims?.extra?.extras ||
      obj.payment_key_claims?.extra ||
      obj.extra_data ||
      obj.order?.extra_data ||
      {};
    const userId = Number(extraData.userId);
    const userType = extraData.userType;
    const plan = extraData.plan;
    const expectedAmountCents = isBillingPlan(plan)
      ? getBillingPlan(plan).amountCents
      : null;
    const paidCents = Number(obj.amount_cents);

    if (
      Number.isSafeInteger(userId) &&
      userId > 0 &&
      (userType === "oauth" || userType === "local") &&
      isBillingPlan(plan)
    ) {
      if (!hasExactPlanAmount(plan, obj.amount_cents)) {
        paymobLog.warn(
          { event: "paymob.webhook.amount_mismatch", plan, expectedAmountCents, paidCents, transactionId: obj.id },
          "Paymob callback rejected: the amount does not match the plan",
        );
        return c.json({ error: "Amount mismatch" }, 400);
      }

      paymobLog.info(
        { event: "paymob.webhook.grant", userId, userType, plan, transactionId: obj.id },
        "Granting the plan from a Paymob callback",
      );
      try {
        await grantProSubscription({
          userId,
          userType,
          plan,
          paymentMethod:
            obj.payment_key_claims?.extra?.payment_method || "paymob",
          transactionId: String(obj.id),
        });
      } catch (err) {
        paymobLog.error({ err, event: "paymob.webhook.grant_failed", userId, userType, plan }, "Granting the plan failed");
        return c.json({ error: "Failed to update subscription" }, 500);
      }
    } else {
      // Which fields were there, not what they said: the metadata is whatever the payment page was given.
      paymobLog.warn(
        { event: "paymob.webhook.bad_metadata", fields: Object.keys(extraData ?? {}), transactionId: obj.id },
        "Paymob callback rejected: missing or invalid user metadata",
      );
      return c.json({ error: "Invalid payment metadata" }, 400);
    }
  }

  return c.json({ ok: true });
});

// ─── WhatsApp Business Platform webhooks (decision 0038) ───
// Meta subscribes the address once with our verify token, then signs every event with the app secret.
app.get("/api/webhooks/whatsapp", (c) => {
  const challenge = subscriptionChallenge(
    { mode: c.req.query("hub.mode"), token: c.req.query("hub.verify_token"), challenge: c.req.query("hub.challenge") },
    env.WHATSAPP_CLOUD_VERIFY_TOKEN,
  );
  return challenge === null ? c.text("Forbidden", 403) : c.text(challenge, 200);
});

app.post("/api/webhooks/whatsapp", async (c) => {
  const raw = await c.req.text();
  if (!hasValidSignature(raw, c.req.header("x-hub-signature-256"), env.WHATSAPP_CLOUD_APP_SECRET)) {
    whatsappWebhookLog.warn({ event: "whatsapp.webhook.bad_signature" }, "WhatsApp webhook refused: signature");
    return c.json({ error: "Invalid signature" }, 401);
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return c.json({ error: "Invalid JSON" }, 400);
  }
  const { handleWebhookEvents } = await import("./lib/whatsapp/outbox");
  const events = parseWebhook(body);
  const { missed } = await handleWebhookEvents(events);
  // The assistant keeps each message and answers after the webhook is acknowledged (decision 0078).
  const { acceptWhatsAppMessages } = await import("./services/agent/channels/whatsapp");
  try {
    await acceptWhatsAppMessages(events);
    if (missed) throw new Error("whatsapp_message_not_recorded");
  } catch (error) {
    // Anything but a 200 has Meta deliver it again; what was kept already is the same row the second time.
    whatsappWebhookLog.error({ err: error, event: "whatsapp.accept_failed" }, "WhatsApp messages were not kept");
    return c.json({ error: "Not kept" }, 500);
  }
  return c.json({ ok: true });
});

// ─── Store Billing Webhooks (Google Play & Apple App Store) ───
app.post("/api/webhooks/google-play", async (c) => {
  const { parseGooglePlayPush, recordGooglePurchase, verifyGooglePlayWebhookAuth } = await import("./lib/store-billing");
  if (!(await verifyGooglePlayWebhookAuth(c.req.header("authorization")))) {
    storeBillingLog.warn({ event: "google_play.webhook.unauthorized" }, "Rejected a Google Play notification");
    return c.json({ error: "Unauthorized" }, 401);
  }
  const push = parseGooglePlayPush(await c.req.json().catch(() => null));
  // A push that is not ours is acknowledged, or Pub/Sub would deliver it for a week.
  if (!push) return c.json({ ok: true });

  const { result, acknowledged } = await recordGooglePurchase({
    purchaseToken: push.purchaseToken,
    owner: null,
    eventId: push.messageId,
    eventType: `rtdn:${push.notificationType}`,
    notificationType: push.notificationType,
  });
  // Delivered again until Google has been told the purchase arrived.
  if (!acknowledged) return c.json({ error: "Not acknowledged" }, 503);
  return c.json({ ok: true, outcome: result.outcome });
});

app.post("/api/webhooks/apple-asn", async (c) => {
  const { parseAndVerifyAppleASN, recordAppleNotice } = await import("./lib/store-billing");
  const parsed = parseAndVerifyAppleASN(await c.req.json().catch(() => null));
  if (!parsed) {
    storeBillingLog.warn({ event: "apple_asn.webhook.rejected" }, "Rejected an App Store notification");
    return c.json({ error: "Invalid notification" }, 400);
  }
  const result = await recordAppleNotice(parsed);
  return c.json({ ok: true, outcome: result.outcome });
});

// What search engines read: the public pages, never the signed-in app or the admin console. Without the website
// there is nothing to index.
app.get("/sitemap.xml", async (c) => {
  if (env.SERVE_WEB_APP !== "true") return c.json({ error: "Not Found" }, 404);
  const { buildSitemapXml } = await import("./seo-router");
  return c.body(await buildSitemapXml(), 200, { "content-type": "application/xml; charset=utf-8" });
});
app.get("/robots.txt", (c) =>
  c.text(
    env.SERVE_WEB_APP === "true"
      ? `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nSitemap: ${env.APP_URL.replace(/\/$/, "")}/sitemap.xml\n`
      : "User-agent: *\nDisallow: /\n",
  ),
);
// The website's service worker, retired (decision 0050). A browser that once opened the website on this host keeps its
// worker, which answers every page, /admin/ included, from the website it stored, so that browser saw the old console
// inside the website instead of this one. The browser asks for /sw.js again to update the worker; without the website
// the answer is this worker, which empties the stored copies, unregisters itself and reloads the open pages from the
// server.
const RETIRED_WEBSITE_WORKER = `// SmartSpend: the website is not served here; this worker removes the one it left behind.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) await caches.delete(key);
    await self.registration.unregister();
    for (const client of await self.clients.matchAll({ type: "window" })) client.navigate(client.url);
  })());
});
`;
app.get("/sw.js", (c, next) =>
  env.SERVE_WEB_APP === "true"
    ? next()
    : c.body(RETIRED_WEBSITE_WORKER, 200, {
        "content-type": "application/javascript; charset=utf-8",
        "cache-control": "no-store",
      }),
);

// The server's own front door when no website is served: what it is, nothing else.
app.get("/", (c, next) => (env.SERVE_WEB_APP === "true" ? next() : c.json({ service: "smartspend-api", console: "/admin/" })));

// Known services' logos (decision 0051): fetched from each service's own listing, stored, and served from here so a
// phone never asks a third party for one. The name carries the content hash, so a file never changes.
app.get("/api/brand-logos/:file", async (c) => {
  const { BRAND_LOGO_FILE } = await import("./lib/capture/brand-logos");
  const file = c.req.param("file");
  if (!BRAND_LOGO_FILE.test(file)) return c.notFound();
  const { getStorageDriver } = await import("./services/storage");
  const bytes = await getStorageDriver().download(`brand-logos/${file}`).catch(() => null);
  if (!bytes) return c.notFound();
  const types: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif", ico: "image/x-icon" };
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": types[file.split(".").pop()!] ?? "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
});

// Health check: the process is up. It says nothing about the database or Redis, which a restart of this process would
// not mend; `/ready` does.
app.get("/health", (c) =>
  c.json({ status: "ok", timestamp: new Date().toISOString() }),
);

// Readiness: the database, Redis, and migration journal match this build. A monitor outside the server and a deploy ask this one.
app.get("/ready", async (c) => {
  const [database, redis, migrations] = await Promise.all([databaseAnswers(), redisAnswers(), migrationsReady()]);
  const ready = database && redis !== false && migrations;
  return c.json({ status: ready ? "ready" : "not_ready", database, redis, migrations }, ready ? 200 : 503);
});

// Serve frontend static assets & run server in production mode
const isDirectBootEntry = !process.argv[1] || process.argv[1].includes("boot");
if (env.NODE_ENV === "production" && isDirectBootEntry) {
  const { serveStatic } = await import("@hono/node-server/serve-static");

  // The admin console (admin/) is a site of its own at /admin, served whether or not the web app is deployed.
  app.get("/admin", (c) => c.redirect("/admin/"));
  app.use(
    "/admin/*",
    serveStatic({
      root: "./dist/admin",
      rewriteRequestPath: (requestPath) => requestPath.replace(/^\/admin/, ""),
      onFound: (filePath, c) => {
        const cc = filePath.includes("/assets/") ? "public, max-age=31536000, immutable" : "no-store";
        c.header("Cache-Control", cc);
        c.header("X-Robots-Tag", "noindex, nofollow");
      },
    }),
  );

  if (env.SERVE_WEB_APP === "true") app.use(
    "/*",
    serveStatic({
      root: "./dist/public",
      precompressed: true,
      onFound: (filePath, c) => {
        const reqPath = c.req.path;
        const isHtmlOrWorkerOrManifest =
          filePath.endsWith(".html") ||
          filePath.endsWith(".webmanifest") ||
          filePath.endsWith("sw.js") ||
          reqPath === "/" ||
          reqPath === "/manifest.webmanifest" ||
          reqPath === "/sw.js" ||
          reqPath === "/index.html";

        const cc = reqPath.startsWith("/assets/")
          ? "public, max-age=31536000, immutable"
          : isHtmlOrWorkerOrManifest
            ? "public, max-age=0, must-revalidate"
            : "public, max-age=86400";

        c.header("Cache-Control", cc);
        if (c.res) {
          c.res.headers.set("Cache-Control", cc);
        }
      },
    }),
  );

  const port = parseInt(env.PORT) || 3000;
  console.log(
    `🚀 SmartSpend Monorepo Server running on http://localhost:${port}`,
  );
  // Live voice calls in production mode, on /api/voice/v2.
  const { createVoiceUpgradeHandler } = await import("./services/voice/gateway");
  const { createVoiceAppCalls } = await import("./services/voice/app-calls");
  startHttpServer(
    app,
    port,
    createVoiceUpgradeHandler({ isAllowedOrigin: isAllowedWebSocketOrigin, appCalls: createVoiceAppCalls(appRouter) }),
    { finishJobs: finishScheduledJobs },
  );
}

export { app };
export default {
  port: parseInt(env.PORT),
  fetch: app.fetch,
};
