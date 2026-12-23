/**
 * What became of a write whose answer never came: the connection dropped after the save was sent, or the server
 * stopped in the middle of it. The records are asked, never guessed about: an entry by the keys it was saved under, a
 * budget or an account by what the draft made. A question that cannot be asked is `unknown`, which nobody may turn
 * into "it was not saved".
 */
import { TRPCError } from "@trpc/server";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import {
  aiPendingActions,
  cashflowSettlements,
  expenses,
  scheduledCashflows,
  userBudgets,
  userWallets,
} from "../../../../../db/schema";
import { db } from "../../../../queries/connection";
import type { Draft } from "../drafts";
import { commitmentRequestId, type CoachDraftPayload } from "./coach";
import type { ToolContext } from "./types";

export type WriteFate = { state: "written"; ids?: number[] } | { state: "absent" } | { state: "unknown" };

/** How long the records may take to answer before the outcome counts as unknown. */
const LOOKUP_MS = 4_000;

/** Codes with which the app's own procedures refuse a write: it did not happen, and trying again gives the same answer. */
const REFUSALS = new Set<string>([
  "BAD_REQUEST",
  "UNAUTHORIZED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "PRECONDITION_FAILED",
  "PAYLOAD_TOO_LARGE",
  "UNPROCESSABLE_CONTENT",
  "TOO_MANY_REQUESTS",
]);

/** False when the app refused the write itself; anything else may have come after the write was kept. */
export function mayHaveBeenWritten(error: unknown): boolean {
  return !(error instanceof TRPCError && REFUSALS.has(error.code));
}

const written = (found: boolean): WriteFate => ({ state: found ? "written" : "absent" });

async function ask(draft: Draft, ctx: ToolContext, requestIds: string[]): Promise<WriteFate> {
  const { userId, userType } = ctx.identity;
  if (draft.kind === "expenses") {
    const ids = await ctx.app.savedExpenses(ctx.identity, requestIds);
    return ids.length === requestIds.length ? { state: "written", ids } : { state: "absent" };
  }
  if (draft.kind === "undo") {
    const { ids } = draft.payload as { ids: number[] };
    const left = await db
      .select({ id: expenses.id })
      .from(expenses)
      .where(and(eq(expenses.userId, userId), eq(expenses.userType, userType), inArray(expenses.id, ids)));
    return written(left.length === 0);
  }
  // By the database's own clock: the draft's age, not its time, so the two clocks and their zones never meet.
  const age = Math.ceil((ctx.now().getTime() - draft.createdAt) / 1_000) + 2;
  const sinceDraft = sql`DATE_SUB(NOW(), INTERVAL ${age} SECOND)`;
  if (draft.kind === "coach") {
    const payload = draft.payload as CoachDraftPayload;
    if (payload.op === "commitment_add") {
      const rows = await db
        .select({ id: scheduledCashflows.id })
        .from(scheduledCashflows)
        .where(
          and(
            eq(scheduledCashflows.userId, userId),
            eq(scheduledCashflows.userType, userType),
            eq(scheduledCashflows.clientRequestId, commitmentRequestId(draft, ctx)),
          ),
        );
      return written(rows.length > 0);
    }
    if (payload.op === "commitment_paid") {
      const rows = await db
        .select({ id: cashflowSettlements.id })
        .from(cashflowSettlements)
        .where(
          and(
            eq(cashflowSettlements.userId, userId),
            eq(cashflowSettlements.userType, userType),
            eq(cashflowSettlements.cashflowId, payload.cashflowId),
            eq(cashflowSettlements.dueDay, payload.dueDay),
            gte(cashflowSettlements.createdAt, sinceDraft),
          ),
        );
      return written(rows.length > 0);
    }
  } else {
    const { actionName, actionId, payload } = draft.payload as { actionName: string; actionId: number; payload: Record<string, unknown> };
    if (actionId) {
      const [row] = await db
        .select({ status: aiPendingActions.status })
        .from(aiPendingActions)
        .where(and(eq(aiPendingActions.id, actionId), eq(aiPendingActions.userId, userId), eq(aiPendingActions.userType, userType)));
      // `confirmed`: it started and never reached its end, which only the screens can tell.
      if (row?.status === "confirmed") return { state: "unknown" };
      return written(row?.status === "executed");
    }
    if (actionName === "budget.create") {
      const rows = await db
        .select({ id: userBudgets.id })
        .from(userBudgets)
        .where(
          and(
            eq(userBudgets.userId, userId),
            eq(userBudgets.userType, userType),
            eq(userBudgets.title, String(payload.title ?? "ميزانية").trim()),
            gte(userBudgets.createdAt, sinceDraft),
          ),
        );
      return written(rows.length > 0);
    }
    if (actionName === "wallet.create") {
      const rows = await db
        .select({ id: userWallets.id })
        .from(userWallets)
        .where(
          and(
            eq(userWallets.userId, userId),
            eq(userWallets.userType, userType),
            eq(userWallets.name, String(payload.name ?? "حساب").trim()),
            gte(userWallets.createdAt, sinceDraft),
          ),
        );
      return written(rows.length > 0);
    }
  }
  // Setting a limit, a name or a status to what it already is changes nothing: such a write is simply made again, once
  // the database answers at all.
  await db.execute(sql`SELECT 1`);
  return { state: "absent" };
}

/** Asks the records what the draft's write came to; `requestIds` are the keys its entries are kept under. */
export async function fateOfWrite(draft: Draft, ctx: ToolContext, requestIds: string[]): Promise<WriteFate> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<WriteFate>((resolve) => {
    timer = setTimeout(() => resolve({ state: "unknown" }), LOOKUP_MS);
  });
  try {
    return await Promise.race([ask(draft, ctx, requestIds), late]);
  } catch {
    return { state: "unknown" };
  } finally {
    clearTimeout(timer);
  }
}
