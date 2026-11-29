/**
 * ─── SmartSpend Backend — Standalone Server ───────────────────────────────────
 *
 * Use this entry point when deploying the backend SEPARATELY from the frontend.
 * Both the isolated PWA (src/) and the standalone Admin Dashboard (admin/)
 * should be deployed independently and set VITE_API_URL to point to this server.
 *
 * This file mounts the pure API Hono app via createApp({ serveWebApp: false }):
 * no static HTML/PWA fallback, no PWA script CSP hashing, and JSON 404 on
 * unmatched routes, while attaching all API routes, webhooks, SSE, crons,
 * and the /api/voice/v2 WebSocket handler.
 *
 * Usage:
 *   npm run backend:dev   → development with hot-reload via tsx watch
 *   npm run backend:build → build standalone bundle
 *   npm run backend:start → run the production bundle
 * ─────────────────────────────────────────────────────────────────────────────
 */
import "dotenv/config";
import { serve } from "@hono/node-server";
import { createVoiceUpgradeHandler } from "./services/voice/gateway";
import { createVoiceAppCalls } from "./services/voice/app-calls";
import { createApp, isAllowedWebSocketOrigin } from "./boot";
import { appRouter } from "./router";
import { env } from "./lib/env";

const app = createApp({ serveWebApp: false });

// Prevent DoS from unhandled promise rejections / uncaught exceptions crashing the process
process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception:", err);
});
process.on("unhandledRejection", (reason, promise) => {
  console.error("Unhandled Rejection at:", promise, "reason:", reason);
});

const port = parseInt(env.PORT) || 3000;
console.log(`🚀 SmartSpend Standalone Server running on http://localhost:${port}`);

const server = serve({ fetch: app.fetch, port, hostname: "0.0.0.0" });

// Live voice calls, on /api/voice/v2.
const handleVoiceUpgrade = createVoiceUpgradeHandler({
  isAllowedOrigin: isAllowedWebSocketOrigin,
  appCalls: createVoiceAppCalls(appRouter),
});
server.on("upgrade", (request, socket, head) => {
  const path = new URL(request.url || "", "http://localhost").pathname;
  if (path.startsWith("/api/voice/v2")) handleVoiceUpgrade(request, socket, head);
});

export { app, server };
