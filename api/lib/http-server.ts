/**
 * The HTTP server both entry points run (`api/boot.ts` in production, `api/server.ts` for the API alone): one place for
 * what keeps the process alive. A call request whose target is no address is refused instead of thrown, an error nobody
 * caught is logged instead of ending everybody's requests, and a stop signal lets the requests and jobs in hand finish.
 */
import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { serve } from "@hono/node-server";
import type { Hono } from "hono";
import { VOICE_SOCKET_PATH } from "../../contracts/voice-protocol";
import { createLogger } from "./log";

const log = createLogger("http-server");

/** Longer than a save or a reading, shorter than the time Docker is given to stop (`stop_grace_period`). */
const DRAIN_MS = 25_000;
/** What a call that was cut needs to write its state down, so the phone can take it up again elsewhere. */
const CUT_CALL_MS = 1_000;

export type UpgradeHandler = (request: IncomingMessage, socket: Duplex, head: Buffer) => void;

/** The path of a request target, or null when it is not one (`//[/..`), which `new URL` answers by throwing. */
export function upgradePath(target: string | undefined): string | null {
  try {
    return new URL(target || "", "http://localhost").pathname;
  } catch {
    return null;
  }
}

function refuse(socket: Duplex, status: string): void {
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
  socket.destroy();
}

/** The sockets of live calls. A server that stops waits for each of them, so a stop has to cut them itself. */
const callSockets = new Set<Duplex>();

/** Hands `/api/voice/v2` upgrades to the live call and refuses every other one. */
export function routeUpgrades(server: Server, voice: UpgradeHandler): void {
  server.on("upgrade", (request, socket, head) => {
    callSockets.add(socket);
    socket.on("close", () => callSockets.delete(socket));
    socket.on("error", () => socket.destroy());
    const path = upgradePath(request.url);
    if (path === null) return refuse(socket, "400 Bad Request");
    if (path !== VOICE_SOCKET_PATH) return refuse(socket, "404 Not Found");
    try {
      voice(request, socket, head);
    } catch (err) {
      log.error({ err, event: "http.upgrade_failed" }, "A call request failed");
      refuse(socket, "500 Internal Server Error");
    }
  });
}

/** One request's mistake must not end the process that answers everybody. */
export function keepProcessAlive(): void {
  process.on("uncaughtException", (err) => log.error({ err, event: "process.uncaught_exception" }, "Uncaught exception"));
  process.on("unhandledRejection", (err) => log.error({ err, event: "process.unhandled_rejection" }, "Unhandled rejection"));
}

export interface DrainOptions {
  drainMs?: number;
  exit?: (code: number) => void;
  /** Starts no further scheduled job and resolves when the running ones have ended. */
  finishJobs?: () => Promise<void>;
}

/**
 * On SIGTERM or SIGINT: no new connection and no new job; the requests and jobs in hand finish, then the process ends.
 * Live calls are cut at once: a call can last minutes, nobody new gets in meanwhile, and the phone resumes a cut call.
 */
export function drainOnSignal(server: Server, options: DrainOptions = {}): void {
  const exit = options.exit ?? ((code: number) => process.exit(code));
  let stopping = false;
  const stop = (signal: string) => {
    if (stopping) return;
    stopping = true;
    log.info({ event: "process.stopping", signal, calls: callSockets.size }, "Stopping: finishing what is in hand");
    const limit = setTimeout(() => {
      log.warn({ event: "process.stop_forced" }, "Some requests or jobs did not finish in time");
      exit(0);
    }, options.drainMs ?? DRAIN_MS);
    const requests = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeIdleConnections();
    const cutCalls = callSockets.size > 0 ? new Promise<void>((resolve) => setTimeout(resolve, CUT_CALL_MS)) : undefined;
    for (const socket of callSockets) socket.destroy();
    void Promise.allSettled([requests, cutCalls, options.finishJobs?.()]).then(() => {
      clearTimeout(limit);
      exit(0);
    });
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
}

/** A server that could not take its port answers nobody: the process ends, so whoever started it sees that. */
export function exitWhenNotListening(server: Server, exit: (code: number) => void = (code) => process.exit(code)): void {
  server.on("error", (err) => {
    log.error({ err, event: "http.server_error" }, "The HTTP server failed");
    if (!server.listening) exit(1);
  });
}

export function startHttpServer(
  app: Hono,
  port: number,
  voice: UpgradeHandler,
  options: Pick<DrainOptions, "finishJobs"> = {},
): Server {
  keepProcessAlive();
  const server = serve({ fetch: app.fetch, port, hostname: "0.0.0.0" }) as Server;
  exitWhenNotListening(server);
  routeUpgrades(server, voice);
  drainOnSignal(server, options);
  return server;
}
