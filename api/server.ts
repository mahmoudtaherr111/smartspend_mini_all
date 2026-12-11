/**
 * The API alone: the Hono app of boot.ts (routes, webhooks, SSE, jobs) with the live voice WebSocket, and no admin
 * console. The product's server is `api/boot.ts` (`npm run dev` in development, `dist/boot.js` in production), which
 * also serves the console at /admin/; this entry is for running or testing the API without it.
 *
 *   npm run backend:dev   → development with reload, through tsx watch
 *   npm run backend:build → the bundle dist/server/server.js
 *   npm run backend:start → run that bundle
 */
import "dotenv/config";
import { serve } from "@hono/node-server";
import { createVoiceUpgradeHandler } from "./services/voice/gateway";
import { createVoiceAppCalls } from "./services/voice/app-calls";
import { app, isAllowedWebSocketOrigin } from "./boot";
import { appRouter } from "./router";
import { env } from "./lib/env";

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
