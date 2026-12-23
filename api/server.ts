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
import { createVoiceUpgradeHandler } from "./services/voice/gateway";
import { createVoiceAppCalls } from "./services/voice/app-calls";
import { app, isAllowedWebSocketOrigin } from "./boot";
import { appRouter } from "./router";
import { env } from "./lib/env";
import { startHttpServer } from "./lib/http-server";

const port = parseInt(env.PORT) || 3000;
console.log(`🚀 SmartSpend Standalone Server running on http://localhost:${port}`);

// Live voice calls, on /api/voice/v2.
const server = startHttpServer(
  app,
  port,
  createVoiceUpgradeHandler({ isAllowedOrigin: isAllowedWebSocketOrigin, appCalls: createVoiceAppCalls(appRouter) }),
);

export { app, server };
