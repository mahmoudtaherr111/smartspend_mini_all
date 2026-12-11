import type { IncomingMessage } from "node:http";
import path from "node:path";
import type { Duplex } from "node:stream";
import type { Plugin } from "vite";
import { VOICE_SOCKET_PATH } from "../contracts/voice-protocol";

// The modules are named by their path on disk, not from the Vite root: the console's dev server (`npm run dev`) has its
// root in admin/, where "/api/..." names nothing, so every call stayed on "connecting" with the socket refused.
const REPO_ROOT = path.resolve(import.meta.dirname, "..");
const serverModule = (file: string) => path.join(REPO_ROOT, file);

/** Hono's dev plugin serves HTTP only. Load voice through the same SSR graph so tickets and sessions are shared. */
export function voiceDevServer(isAllowedOrigin: (origin: string | undefined) => boolean): Plugin {
  return {
    name: "smartspend-voice",
    apply: "serve",
    configureServer(server) {
      const http = server.httpServer;
      if (!http) return;
      const upgrade = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
        const pathname = new URL(request.url || "/", "http://localhost").pathname;
        if (!pathname.startsWith(VOICE_SOCKET_PATH)) return; // Leave Vite's HMR socket alone.
        socket.on("error", () => socket.destroy());
        if (pathname !== VOICE_SOCKET_PATH || !isAllowedOrigin(request.headers.origin)) {
          socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
          return;
        }
        // The API's own entry first, as in production: it loads `.env` (`dotenv/config`) before anything reads the
        // environment. Loaded on their own, the voice modules met an empty environment whenever a call was the first
        // request the dev server saw, and every call was refused (503) until something else loaded the API.
        void server
          .ssrLoadModule(serverModule("api/boot.ts"))
          .then(() =>
            Promise.all([
              server.ssrLoadModule(serverModule("api/services/voice/gateway/index.ts")),
              server.ssrLoadModule(serverModule("api/services/voice/app-calls.ts")),
              server.ssrLoadModule(serverModule("api/router.ts")),
            ]),
          )
          .then(([gateway, calls, router]) => {
          if (socket.destroyed) return;
          const handle = gateway.createVoiceUpgradeHandler({
            isAllowedOrigin,
            appCalls: calls.createVoiceAppCalls(router.appRouter),
          });
          handle(request, socket, head);
        }).catch(() => {
          // No headers, tickets or query strings in logs, including module-load failures.
          server.config.logger.error("[voice] Could not load the voice gateway.");
          if (!socket.destroyed) socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
        });
      };
      http.on("upgrade", upgrade);
      http.once("close", () => http.off("upgrade", upgrade));
    },
  };
}
