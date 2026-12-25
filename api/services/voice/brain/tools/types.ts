import type { CaptureWalletKind } from "../../../../../contracts/capture";
import type { ToolDeclaration } from "../../engine/types";
import type { CallIdentity, ToolRunOutcome } from "../../gateway/call-session";
import type { DraftBook } from "../drafts";
import type { FactLedger } from "../facts";

export interface ParsedExpenseItem {
  amount: number;
  readingItemId?: string;
  type: string;
  category: string;
  subCategory?: string;
  description?: string;
  date?: string;
  /** A refund ("incoming" expense), or which way a loan or gam3eya transfer moved (contracts/expense-save.ts). */
  direction?: "incoming" | "outgoing";
  /** The person beside the purpose, linked to a contact on save; both or neither. */
  personName?: string;
  personRelationship?: string;
  /** The wallet or card matched by the reader, when any. */
  walletName?: string;
}

export interface ParseOutcome {
  decision: "auto_save" | "review" | "clarify";
  items: ParsedExpenseItem[];
  clarificationQuestion?: string;
  noticeOnly?: true;
  /** The next reply replaces the original sentence rather than supplying a missing detail. */
  restateSentence?: boolean;
  clarificationId?: number;
  classificationLogId?: number;
  /** What the parser's LLM call cost at the provider, added to the call's tool cost and daily cap. */
  costUsd?: number;
}

export interface PendingVoiceClarification {
  id: number;
  words: string;
  at: number;
  restateSentence?: boolean;
}

export interface SaveExpenseItem extends ParsedExpenseItem {
  businessId?: number;
  rawText: string;
  classificationLogId?: number;
  clientRequestId: string;
}

/** A deleted entry as its row held it, so an undo can bring back the same entry. */
export type RemovedEntry = { id: number } & Record<string, unknown>;

/** "ليك وعليك", as the debts screen shows it (`expense.getDebtBalances`). */
export interface DebtStanding {
  people: Array<{
    name: string;
    contactId?: number | null;
    balance: number;
    lent: number;
    received: number;
    count: number;
    lastDate: string;
  }>;
  owedToYou: number;
  youOwe: number;
  gam3eya: {
    paid: number;
    received: number;
    held: number;
    installments: number;
  };
}

/** An installment plan with what is left, as the installments screen shows it (`expense.listInstallmentPlans`). */
export interface InstallmentStanding {
  title: string;
  keyword: string;
  monthlyAmount: number;
  totalInstallments: number;
  paid: number;
  remaining: number;
  remainingAmount: number;
  /** linked: from payments tied to its due dates; keyword: from payments whose words name it. */
  countedBy: "linked" | "keyword" | "ambiguous";
}

/** A season's personal spending and the same season a year before (`expense.getSeasonSpending`). */
export interface SeasonSpending {
  label: string;
  startDay: string;
  endDay: string;
  total: number;
  count: number;
  byCategory: Array<{ category: string; amount: number }>;
  previous: { startDay: string; endDay: string; total: number } | null;
}

export interface BudgetStatus {
  id: number;
  /** Active budgets count spending; a paused one is listed so it can be resumed. */
  status: "active" | "paused";
  title: string;
  category: string | null;
  limit: number;
  spent: number;
  percent: number;
  exceeded: boolean;
}

/** What an account is, as the accounts screen saves it; a credit card has `owed`, never a balance. */
export interface WalletKindInput {
  balanceKind?: CaptureWalletKind;
  owed?: string;
  creditLimit?: string;
}

/**
 * What the call does through the app's own procedures, so a spoken expense is parsed, saved and undone exactly
 * like a typed one (the classification pipeline, rollups, streak, caches, budget alerts). Built in the server
 * entry points from the tRPC router; tests pass fakes.
 */
export interface VoiceAppCalls {
  parseExpense(
    identity: CallIdentity,
    text: string,
    scope?: {
      businessId?: number;
      channel?: "voice" | "chat" | "whatsapp";
      /** A text channel's words came from a voice note: a person named in them may have been misheard. */
      spoken?: boolean;
    },
  ): Promise<ParseOutcome>;
  saveExpenses(
    identity: CallIdentity,
    items: SaveExpenseItem[],
    options?: { channel?: "voice" | "chat" | "whatsapp" },
  ): Promise<{ ids: number[] }>;
  /** The entries already kept under these request keys, in the keys' order: what a save with no answer came to. */
  savedExpenses(identity: CallIdentity, clientRequestIds: string[]): Promise<number[]>;
  /**
   * Deletes the call's own records; answers how many of them are gone now (one deleted before counts), so a partial
   * undo is said as one, and the rows it removed, which `restoreExpense` brings back.
   */
  deleteExpenses(identity: CallIdentity, ids: number[]): Promise<{ deleted: number; rows?: RemovedEntry[] }>;
  /** Brings back an entry `deleteExpenses` removed: the same money, day, category, wallet and person. Once per entry. */
  restoreExpense(identity: CallIdentity, row: RemovedEntry): Promise<{ id: number }>;
  /** Corrects the amount or the day of one of its own records (the edit dialog's procedure, its rollups and checks). */
  updateExpense(identity: CallIdentity, id: number, change: { amount?: number; date?: string }): Promise<void>;
  listBudgets(identity: CallIdentity): Promise<BudgetStatus[]>;
  /** Debts and the gam3eya, from the loans and gam3eya transfers recorded (the debts screen's procedure). */
  debts(identity: CallIdentity): Promise<DebtStanding>;
  /** Active installment plans (the installments screen's procedure). */
  installments(identity: CallIdentity): Promise<InstallmentStanding[]>;
  /** A season's spending; null when the season is not known for that year. */
  season(identity: CallIdentity, season: string, year?: number): Promise<SeasonSpending | null>;
  /**
   * The user's business (the business screen's procedure, behind its plan feature): its id and name, "none" without
   * one, "not_in_plan" when the plan does not include businesses.
   */
  business(identity: CallIdentity): Promise<{ id: number; name: string } | "none" | "not_in_plan">;
  /** A new budget through the budget screen's procedure (its ownership, amount and purpose checks). */
  createBudget(identity: CallIdentity, input: { title: string; category?: string; monthlyLimit: number; linkedGoalId?: number }): Promise<{ budgetId: number }>;
  /** A new wallet or account through the wallets screen's procedure (ledger lock, digits rules, its facts). */
  createWallet(identity: CallIdentity, input: { name: string; provider: string; lastFourDigits?: string; balance?: string } & WalletKindInput): Promise<{ walletId: number }>;
  updateWallet(identity: CallIdentity, input: { id: number; name?: string; provider?: string; lastFourDigits?: string; balance?: string } & WalletKindInput): Promise<void>;
  /** A commitment through the commitments screen's procedure (plan feature, active limit, filing, contacts). */
  createCommitment(identity: CallIdentity, input: Record<string, unknown>): Promise<{ id: number }>;
  /** Changes a budget's monthly limit or pauses/resumes it (the budget screen's procedure, which checks ownership). */
  updateBudget(identity: CallIdentity, budgetId: number, change: { monthlyLimit?: number; status?: "active" | "paused" }): Promise<void>;
  /** A question the parser opened for the home screen that the call has answered itself. */
  dismissClarification(identity: CallIdentity, clarificationId: number): Promise<void>;
  /** The words of an entry still waiting for the user's answer, when it is theirs and still waiting. */
  waitingEntry(identity: CallIdentity, clarificationId: number): Promise<{ words: string; restateSentence?: true } | null>;
  /** The user's answer to a profile question, saved as a tap on the Home card would save it. */
  answerProfileQuestion(identity: CallIdentity, key: string, value: unknown, skipped: boolean): Promise<void>;
}

export interface ToolContext {
  identity: CallIdentity;
  /**
   * Where the assistant runs: the live call (absent, the default) or a text channel. Text channels save a clear
   * recording at once (the reader's `auto_save`, the owner's decision for chat and WhatsApp), name figures by ref, and
   * mark what they remember with their own source.
   */
  channel?: "voice" | "chat" | "whatsapp";
  /** A text channel's turn whose words came from a voice note (WhatsApp): read as speech by the recording reader. */
  spoken?: boolean;
  /**
   * How tool responses shape facts for their consumer:
   * - `voice`: spoken `say` without duplicating raw `value` (cards still receive `value`)
   * - `text`: raw `value` + `ref` without spoken `say` prose (for chat/WhatsApp `{{ref}}` answers)
   * - `analyst`: minimal raw `value` + `ref` without spoken `say` or UI cards (for the internal analyst loop)
   * Defaults to `"text"` when `channel` is `"chat"` or `"whatsapp"`, else `"voice"`.
   */
  renderMode?: "voice" | "text" | "analyst";
  ledger: FactLedger;
  drafts: DraftBook;
  app: VoiceAppCalls;
  /** Text channels: entries a correction changed or deleted in this turn, so the receipts already shown follow. */
  amended?: Array<{ expenseId: number; amount?: number; deleted?: boolean }>;
  /** Text channels: entries this conversation deleted, kept so the undo on their card can bring them back. */
  removed?: Array<{ expenseId: number; at: number; label: string; amount: number; row: RemovedEntry }>;
  /** Text channels: how long a receipt's undo works. */
  undoMinutes?: number;
  /**
   * Text channels: the message being answered. What it saves at once is kept under keys made from it (`requestKey` in
   * record.ts), so answering the same message again finds the entries instead of adding them.
   */
  message?: { key: string; startedAt: number; used: Map<number, number> };
  signal: AbortSignal;
  now: () => Date;
  /** Salary day for the finance layer, read once per call. */
  salaryDay: () => Promise<number | undefined>;
  /** Questions the parser opened on the home screen during this call, closed once the call records the expense. */
  openClarifications: number[];
  /** Latest unanswered clarification opened by `record_draft` in this call, so a follow-up keeps dates like «امبارح». */
  pendingClarification?: { current: PendingVoiceClarification | null };
  /** Text channels: when the person was asked for an amount they had not said, until a recording has one. */
  amountAsked?: { at: number | null };
  /**
   * The user's ledger generation (`getFinanceCacheGen`) the call last saw. When a read finds it moved without a
   * write of the call's own (a bank message, another device), every figure read before is out of date.
   */
  records?: { seen: number | null };
  /** The coach call: its plan and commitment reads and drafts are available (api/services/voice/brain/tools/coach.ts). */
  coach?: boolean;
  /** What the user asked to forget during the call, handed to the post-call summary with the words (never stored). */
  forgotten?: string[];
  beforeWrite?: (draftId: string) => Promise<boolean>;
  /** Deep analysis left in this call: the plan's highest level, how many it allows and how many ran. */
  analysis?: { maxLevel: "off" | "low" | "medium" | "high"; perCall: number; used: number };
}

export interface VoiceTool {
  declaration: ToolDeclaration;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolRunOutcome>;
}

export const str = (value: unknown, max = 200): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;

export const num = (value: unknown): number | undefined => {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};

/** Effective response rendering mode for the current tool consumer. */
export function renderModeOf(ctx: Pick<ToolContext, "channel" | "renderMode">): "voice" | "text" | "analyst" {
  if (ctx.renderMode) return ctx.renderMode;
  return ctx.channel === "chat" || ctx.channel === "whatsapp" ? "text" : "voice";
}

export function isTextChannel(ctx: Pick<ToolContext, "channel">): boolean {
  return ctx.channel === "chat" || ctx.channel === "whatsapp";
}
