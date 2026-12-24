import { randomUUID } from "node:crypto";
import type { TRPCError } from "@trpc/server";
import { createLogger } from "./log";

const log = createLogger("trpc");

export interface FailedRequest {
  error: TRPCError;
  path?: string;
  ctx?: { user?: { id: number; type: string } | null };
  req?: Request;
}

/**
 * The `onError` of the tRPC endpoint. tRPC turns a thrown error into an answer, so nothing else sees it: this writes what
 * broke, where and for whom. A refusal the server meant (not signed in, a limit, bad input) is an answer, not a fault.
 */
export function reportRequestError({ error, path, ctx, req }: FailedRequest): void {
  if (error.code !== "INTERNAL_SERVER_ERROR") return;
  log.error(
    {
      err: error.cause ?? error,
      event: "trpc.request_failed",
      path,
      userId: ctx?.user?.id,
      userType: ctx?.user?.type,
      // Nginx names each request and writes the name in its own log; without a proxy one is made here.
      requestId: req?.headers.get("x-request-id") || randomUUID(),
    },
    "A request failed",
  );
}
