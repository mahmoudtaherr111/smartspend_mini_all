/**
 * change_draft's fields for the kinds the action runtime validates (a goal, a budget, a wallet, a recategorization).
 *
 * The live call declares one `fields` shape for every action (`COACH_FIELDS_SCHEMA`: `title`, `amount`, `limit`,
 * `end_day`, ids from a read), while the action runtime checks its own payloads (`targetAmount`, `monthlyLimit`,
 * `walletId`, `expenseId`, ...; `api/services/action-runtime/extended-actions.ts`). Passed through as it came, a goal was
 * saved without its amount or date, and a budget, a wallet or a recategorization was refused as missing fields, since
 * Gemini fills only the keys a schema declares. This turns the call's shape into the runtime's; a runtime key sent as
 * such still counts. Every amount it carries is listed, so the call can hold it to what was read, computed or said.
 */
import { westernDigits } from "../../../../../contracts/arabic-text";
import { CAPTURE_WALLET_KINDS, type CaptureWalletKind } from "../../../../../contracts/capture";
import { num, str } from "./types";

export interface RuntimeFields {
  /** The runtime's payload, only the keys that were given. Empty when the fields named nothing it uses. */
  payload: Record<string, unknown>;
  /** Money the payload carries, to be checked against the call's facts and the user's words before drafting. */
  amounts: number[];
}

const GOAL_STATUS = ["active", "completed", "cancelled"] as const;

/** The value the app keeps for each kind of wallet (`WalletKind.provider` in the Flutter app). */
const PROVIDERS: Array<[RegExp, string]> = [
  [/فودافون|vodafone/i, "VodafoneCash"],
  [/انستا|إنستا|insta/i, "InstaPay"],
  [/اورنج|أورنج|orange/i, "OrangeMoney"],
  [/اتصالات|etisalat|e&/i, "EtisalatCash"],
  [/فوري|fawry/i, "Fawry"],
  [/سي اي بي|سي آي بي|التجاري الدولي|\bcib\b/i, "CIB"],
  [/الأهلي|الاهلي|\bnbe\b/i, "NBE"],
  [/بنك مصر|banque ?misr/i, "BanqueMisr"],
  [/qnb|كيو ان بي/i, "QNB"],
  [/فيزا|كارت|بطاقة|visa|master|ماستر/i, "Visa"],
];

/** A provider the app shows with its own icon when the words name one, else the words as they were. */
export function walletProvider(...words: Array<string | undefined>): string | undefined {
  for (const text of words) {
    if (!text) continue;
    const known = PROVIDERS.find(([pattern]) => pattern.test(text));
    if (known) return known[1];
  }
  return undefined;
}

/** Mobile wallets and payment apps: nothing is owed on them. */
const MOBILE_WALLETS: ReadonlySet<string> = new Set(["VodafoneCash", "InstaPay", "OrangeMoney", "EtisalatCash", "Fawry"]);

/** The kind a new account's own words name: cash in the pocket, or a credit card. A debt or a limit on it names one too. */
function kindInWords(known: string | undefined, debtOrLimit: boolean, ...words: Array<string | undefined>): CaptureWalletKind | undefined {
  const said = words.filter(Boolean).join(" ");
  if (/كريدت|كريديت|ائتمان|credit/i.test(said)) return "credit";
  if (known === undefined && /(?:^|[\s،])(?:ال)?(?:كاش|نقدي|نقدية|cash)(?=$|[\s،])/i.test(said)) return "cash";
  return debtOrLimit && !(known && MOBILE_WALLETS.has(known)) ? "credit" : undefined;
}

const integer = (value: unknown): number | undefined => {
  const n = num(value);
  return n !== undefined && Number.isSafeInteger(n) && n > 0 ? n : undefined;
};

const positive = (value: unknown): number | undefined => {
  const n = num(value);
  return n !== undefined && n > 0 ? n : undefined;
};

const calendarDay = (value: unknown): string | undefined =>
  typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim()) ? value.trim() : undefined;

const lastFour = (value: unknown): string | undefined => {
  const digits = westernDigits(String(value ?? "")).replace(/\D/g, "");
  return digits.length === 4 ? digits : undefined;
};

/** A balance as the wallet procedures take it: digits with at most two decimals. */
const balanceText = (value: number | undefined): string | undefined =>
  value === undefined || value < 0 ? undefined : String(Math.round(value * 100) / 100);

/** The first value given, runtime key first. */
const first = (fields: Record<string, unknown>, ...keys: string[]): unknown => {
  for (const key of keys) {
    const value = fields[key];
    if (value !== undefined && value !== null && value !== "") return value;
  }
  return undefined;
};

const defined = (record: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

/** The runtime payload for a change_draft action; null for an action the runtime does not validate. */
export function runtimeFields(action: string, fields: Record<string, unknown>): RuntimeFields | null {
  switch (action) {
    case "goal_create": {
      const targetAmount = positive(first(fields, "targetAmount", "amount"));
      return {
        payload: defined({
          title: str(first(fields, "title", "goal"), 200),
          description: str(fields.description, 1000),
          targetAmount,
          targetDate: calendarDay(first(fields, "targetDate", "end_day")),
        }),
        amounts: targetAmount === undefined ? [] : [targetAmount],
      };
    }
    case "goal_update": {
      const targetAmount = positive(first(fields, "targetAmount", "amount"));
      const status = String(fields.status ?? "");
      return {
        payload: defined({
          goalId: integer(first(fields, "goalId", "goal_id")),
          title: str(fields.title, 200),
          description: str(fields.description, 1000),
          targetAmount,
          targetDate: calendarDay(first(fields, "targetDate", "end_day")),
          status: (GOAL_STATUS as readonly string[]).includes(status) ? status : undefined,
        }),
        amounts: targetAmount === undefined ? [] : [targetAmount],
      };
    }
    case "budget_create": {
      const category = str(fields.category, 100);
      const monthlyLimit = positive(first(fields, "monthlyLimit", "limit", "amount"));
      return {
        payload: defined({
          title: str(fields.title, 200) ?? (category ? `ميزانية ${category}` : undefined),
          category,
          monthlyLimit,
          linkedGoalId: integer(first(fields, "linkedGoalId", "goal_id")),
        }),
        amounts: monthlyLimit === undefined ? [] : [monthlyLimit],
      };
    }
    case "wallet_create":
    case "wallet_update": {
      const name = str(first(fields, "name", "title"), 100);
      const balance = num(first(fields, "balance", "amount"));
      const provider = str(fields.provider, 50);
      const known = walletProvider(provider, name);
      const limit = positive(first(fields, "creditLimit", "credit_limit"));
      const given = first(fields, "balanceKind", "account_kind");
      const balanceKind = (CAPTURE_WALLET_KINDS as readonly unknown[]).includes(given)
        ? (given as CaptureWalletKind)
        : action === "wallet_create" ? kindInWords(known, num(fields.owed) !== undefined || limit !== undefined, provider, name) : undefined;
      // What is owed is a debt however its sign came; a balance below zero on a credit card is the same thing.
      const debt = num(fields.owed) ?? (balanceKind === "credit" && balance !== undefined && balance < 0 ? balance : undefined);
      const owed = debt === undefined ? undefined : Math.abs(debt);
      return {
        payload: defined({
          ...(action === "wallet_update" ? { walletId: integer(first(fields, "walletId", "wallet_id")) } : {}),
          name,
          // A new wallet needs a kind; the app shows an unknown one as a card.
          provider: known ?? provider ?? (action === "wallet_create" ? (balanceKind === "cash" ? "Cash" : "other") : undefined),
          lastFourDigits: lastFour(first(fields, "lastFourDigits", "last_four")),
          balanceKind,
          balance: owed === undefined ? balanceText(balance) : undefined,
          owed: balanceText(owed),
          creditLimit: balanceText(limit),
        }),
        amounts: [owed ?? balance, limit].filter((value): value is number => value !== undefined && value > 0),
      };
    }
    case "recategorize":
      return {
        payload: defined({
          expenseId: integer(first(fields, "expenseId", "expense_id")),
          category: str(fields.category, 100),
          subCategory: str(first(fields, "subCategory", "sub_category"), 100),
        }),
        amounts: [],
      };
    case "profile_update":
      return { payload: { ...fields }, amounts: [] };
    default:
      return null;
  }
}

/** Where the model finds a field the runtime refused as missing, said to the model, never to the user. */
const FIELD_HINTS: Record<string, string> = {
  goalId: "goal_id من money_query goals",
  walletId: "wallet_id من money_query balance",
  expenseId: "expense_id من money_query transactions أو why",
  monthlyLimit: "limit (الحد في الشهر) من كلام المستخدم",
  title: "title",
  name: "title (اسم المحفظة)",
  provider: "provider",
  category: "category",
};

/** The fields a refused payload lacks, as the model should send them; empty when the error names none. */
export function missingFieldHints(error: unknown): string[] {
  const issues = (error as { issues?: Array<{ path?: unknown[] }> } | null)?.issues;
  if (!Array.isArray(issues)) return [];
  const names = new Set<string>();
  for (const issue of issues) {
    const key = issue.path?.[0];
    if (typeof key === "string") names.add(FIELD_HINTS[key] ?? key);
  }
  return [...names];
}
