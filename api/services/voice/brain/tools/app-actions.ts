/**
 * The registry of writes the call runs through the app's own procedures (`ctx.app`, the tRPC caller acting as the
 * user), never through a second copy of their logic: ownership, plan limits, the ledger lock and a credit card's
 * position stay the app's. Each entry turns a confirmed draft's payload into one procedure call and returns the
 * receipt said to the user and the record kept in the AI action memory, in the shape the chat's undo reads
 * (`api/services/action-runtime/extended-actions.ts#undoAction`), so «الغي آخر حاجة» in the chat reaches it too.
 *
 * A new kind is one entry here; a kind with no entry runs through the action runtime (`confirmAction`).
 */
import { and, eq } from "drizzle-orm";
import { aiActionMemory, userWallets } from "../../../../../db/schema";
import { walletFactsOf } from "../../../../lib/capture/wallet-links";
import { db } from "../../../../queries/connection";
import type { RuntimeActionName } from "../../../action-runtime";
import { spellAmount } from "../spoken";
import type { ToolContext, WalletKindInput } from "./types";

export interface AppActionResult {
  /** Said to the user: the write is done. */
  receipt: string;
  /** Kept in the AI action memory as the undo target; null when the write cannot be undone from the chat. */
  memory: Record<string, unknown> | null;
}

export interface AppAction {
  run(payload: Record<string, unknown>, ctx: ToolContext): Promise<AppActionResult>;
}

const text = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
const money = (value: unknown) => (value === undefined || value === null || value === "" ? undefined : String(value));

const kindInput = (payload: Record<string, unknown>): WalletKindInput => ({
  balanceKind: payload.balanceKind as WalletKindInput["balanceKind"],
  owed: money(payload.owed),
  creditLimit: money(payload.creditLimit),
});

export const APP_ACTIONS: Partial<Record<RuntimeActionName, AppAction>> = {
  "budget.create": {
    async run(payload, ctx) {
      const limit = Number(payload.monthlyLimit);
      const title = text(payload.title) ?? "ميزانية";
      // The title already starts with the word («ميزانية تسوق ولبس»).
      const named = title.replace(/^ميزانية\s+/, "");
      const { budgetId } = await ctx.app.createBudget(ctx.identity, {
        title,
        category: text(payload.category),
        monthlyLimit: limit,
        linkedGoalId: Number(payload.linkedGoalId) || undefined,
      });
      const limitLabel =
        ctx.channel && ctx.channel !== "voice"
          ? `${limit.toLocaleString("en-US")} جنيه`
          : spellAmount(limit, { exact: true }).text;
      return {
        receipt: `اتعملت ميزانية ${named} بحد ${limitLabel} في الشهر`.replace(/\s+/g, " "),
        memory: { budgetId },
      };
    },
  },
  "wallet.create": {
    async run(payload, ctx) {
      const name = text(payload.name) ?? "حساب";
      const { walletId } = await ctx.app.createWallet(ctx.identity, {
        name,
        provider: text(payload.provider) ?? "other",
        lastFourDigits: text(payload.lastFourDigits),
        balance: money(payload.balance),
        ...kindInput(payload),
      });
      return { receipt: `اتضاف ${name}`, memory: { walletId } };
    },
  },
  "wallet.update": {
    async run(payload, ctx) {
      const walletId = Number(payload.walletId);
      // The state before the change is what the chat's undo restores.
      const [before] = await db
        .select({ name: userWallets.name, provider: userWallets.provider, lastFourDigits: userWallets.lastFourDigits, balance: userWallets.balance })
        .from(userWallets)
        .where(and(eq(userWallets.id, walletId), eq(userWallets.userId, ctx.identity.userId), eq(userWallets.userType, ctx.identity.userType)))
        .limit(1);
      const facts = before ? await walletFactsOf({ userId: ctx.identity.userId, userType: ctx.identity.userType }, walletId) : null;
      await ctx.app.updateWallet(ctx.identity, {
        id: walletId,
        name: text(payload.name),
        provider: text(payload.provider),
        lastFourDigits: text(payload.lastFourDigits),
        balance: money(payload.balance),
        ...kindInput(payload),
      });
      return { receipt: `اتعدل ${text(payload.name) ?? "الحساب"}`, memory: before ? { walletId, previous: { ...before, facts } } : null };
    },
  },
};

/**
 * A write the call made, kept in the AI action memory like one made from the chat. Nothing said is stored: the summary
 * is the receipt line, the payload ids and the call it came from.
 */
export async function rememberCallAction(
  ctx: ToolContext,
  actionName: string,
  summary: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await db
    .insert(aiActionMemory)
    .values({
      userId: ctx.identity.userId,
      userType: ctx.identity.userType,
      actionName,
      status: "executed",
      summary,
      payload: { ...payload, source: ctx.channel ?? "voice_call", callId: ctx.identity.callId },
    })
    .catch(() => undefined);
}

/** Runs a draft's action through the registry; null when the kind has no entry (the action runtime runs it). */
export async function runAppAction(
  actionName: RuntimeActionName,
  payload: Record<string, unknown>,
  ctx: ToolContext,
): Promise<string | null> {
  const action = APP_ACTIONS[actionName];
  if (!action) return null;
  const { receipt, memory } = await action.run(payload, ctx);
  if (memory) await rememberCallAction(ctx, actionName, receipt, memory);
  return receipt;
}
