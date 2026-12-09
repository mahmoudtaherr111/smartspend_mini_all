/**
 * Accounts made from messages (decision 0069). The person pays as usual; the first completed movement of money from a
 * bank, a wallet or a fintech the catalog knows, or from a sender id it does not know yet, makes that account in their
 * list: the sender's name and the card's or account's last digits. Nothing waits for them: the account is marked new
 * until they look at it, and one they delete is never made again. A way to pay (InstaPay, Fawry, Meeza: catalog kind
 * `payment_network`) and a messaging app are never accounts.
 *
 * Whether a card is a credit, debit or prepaid card is read from the words of the message while its text is whole
 * (`cardKindOf`), the way the account's mark is (decision 0068); only the kind is kept.
 */
import { and, eq } from "drizzle-orm";
import { captureMarkers, userWallets } from "../../../db/schema";
import type { CaptureWalletKind } from "../../../contracts/capture";
import type { LedgerTx } from "../../services/ledger-writer";
import { asciiDigits } from "../anonymizer";
import { normalizeArabic } from "../unified-normalizer";
import type { CaptureCatalog, CaptureSource } from "./catalog";
import type { CaptureOwner } from "./devices";
import { foldSender, type WalletForChoice } from "./wallet-choice";
import { setCreditPosition, setWalletAuto, setWalletSender } from "./wallet-links";

export type CardKind = "credit" | "debit" | "prepaid";

// Compared on the folded text: ة is ه and ئ is ي there («ائتمان» reads «ايتمان»).
const CREDIT = /(?:ايتمان|credit\s*card|\bcredit\b)/iu;
const PREPAID = /(?:مسبق[هو]? ?الدفع|prepaid)/iu;
const DEBIT = /(?:خصم مباشر|(?:بطاقه|كارت) الخصم|debit\s*card|\bdebit\b)/iu;
/** A bank whose name holds one of those words. */
const NAMES = /credit\s+agricole|كريدي\s*اجريكول/giu;

/** The kind of card the message names, from its own words; null when it names none or more than one. */
export function cardKindOf(text: string): CardKind | null {
  const folded = normalizeArabic(asciiDigits(text)).toLowerCase().replace(NAMES, " ");
  const found = ([["credit", CREDIT], ["prepaid", PREPAID], ["debit", DEBIT]] as const).filter(([, pattern]) => pattern.test(folded)).map(([kind]) => kind);
  return found.length === 1 ? found[0] : null;
}

/** What a sender is to the person's accounts. */
export interface MessageKey {
  sourceSlug: string | null;
  /** The sender id as the phone gave it, for an account's name and key when the catalog does not know it. */
  sender: string | null;
  /** A way to pay: its messages land on a bank account, never on one of their own. */
  rail: boolean;
  /** Its messages may make an account: a bank, a wallet, a fintech, or a sender id the catalog does not know. */
  accountable: boolean;
  source: CaptureSource | null;
}

/** A sender id a bank or a wallet uses: Latin letters, digits and a few signs, 2 to 15 of them, not only digits. */
export function looksLikeSenderId(sender: string | null | undefined): boolean {
  const value = (sender ?? "").trim();
  return /^[A-Za-z0-9][A-Za-z0-9 .&_+-]{1,14}$/.test(value) && /[A-Za-z]/.test(value);
}

export function messageKeyOf(catalog: CaptureCatalog, sourceSlug: string | null, sender: string | null | undefined): MessageKey {
  const source = sourceSlug ? catalog.sources.find((item) => item.slug === sourceSlug) ?? null : null;
  if (source) {
    const rail = source.kind === "payment_network";
    return { sourceSlug, sender: sender ?? null, rail, accountable: ["bank", "wallet", "fintech"].includes(source.kind), source };
  }
  const known = looksLikeSenderId(sender);
  return { sourceSlug: null, sender: known ? sender!.trim() : null, rail: false, accountable: known, source: null };
}

/** The key a declined account is remembered by: `<source or s:sender>:<digits or nothing>`. */
export function declineKeyOf(key: Pick<MessageKey, "sourceSlug" | "sender">, digits: string | null): string | null {
  const head = key.sourceSlug ?? (key.sender ? `s:${foldSender(key.sender)}` : null);
  return head ? `${head}:${digits ? digits.slice(-3) : ""}`.slice(0, 120) : null;
}

/** The balance type an account made from a message starts with. */
export function startingKind(key: MessageKey, cardKind: CardKind | null, card: boolean, account: boolean): CaptureWalletKind {
  if (key.source?.kind === "wallet") return "cash";
  if (cardKind === "credit") return "credit";
  if (cardKind === "prepaid") return "prepaid";
  if (cardKind === "debit") return "debit";
  if (account && !card) return "bank";
  return "unknown";
}

/**
 * Makes the account a message asked for, inside the caller's transaction (the person is locked), and adds it to the
 * run's accounts so the next message of the batch finds it. Returns its id.
 */
export async function createAccountFromMessage(
  tx: LedgerTx,
  owner: CaptureOwner,
  wallets: WalletForChoice[],
  key: MessageKey,
  found: { cardSuffix: string | null; accountSuffix: string | null; cardKind: CardKind | null },
): Promise<number> {
  // An account number may come with up to eight digits: the name and the match keep the last four.
  const digits = (found.cardSuffix ?? found.accountSuffix)?.slice(-4) ?? null;
  const label = key.source ? key.source.nameAr : key.sender!;
  const name = (digits ? `${label} ••${digits}` : label).slice(0, 100);
  const [inserted] = await tx.insert(userWallets).values({
    userId: owner.userId,
    userType: owner.userType,
    name,
    provider: (key.source?.nameEn ?? key.sender ?? "Bank").slice(0, 50),
    lastFourDigits: digits && /^\d{3,4}$/.test(digits) ? digits : null,
    captureSourceSlug: key.sourceSlug,
  });
  const walletId = Number((inserted as { insertId?: number }).insertId);
  if (!key.sourceSlug && key.sender) await setWalletSender(tx, owner, walletId, key.sender);
  const kind = startingKind(key, found.cardKind, !!found.cardSuffix, !!found.accountSuffix);
  if (kind !== "unknown") await tx.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind: "wallet_kind", value: `${walletId}:${kind}` });
  if (kind === "credit") await setCreditPosition(tx, owner, walletId, true);
  await setWalletAuto(tx, owner, walletId, "new");
  wallets.push({
    id: walletId,
    lastFourDigits: digits && /^\d{3,4}$/.test(digits) ? digits : null,
    captureSourceSlug: key.sourceSlug,
    sender: key.sourceSlug ? null : foldSender(key.sender),
    extraDigits: [],
    marked: false,
    // As `walletForChoice` sees it: a bank account or debit card, or any card of a bank that is not a credit card.
    bankLike: kind === "bank" || kind === "debit" || (key.source?.kind === "bank" && kind !== "credit"),
  });
  return walletId;
}

/** Accounts the person deleted after they were made from messages: never made again. */
export async function declinedAccountKeys(tx: Pick<LedgerTx, "select">, owner: CaptureOwner): Promise<Set<string>> {
  const rows = await tx.select({ value: captureMarkers.value }).from(captureMarkers)
    .where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "no_wallet")));
  return new Set(rows.map((row) => row.value));
}

/** The wallet row's own columns, for callers that only have the id. */
export async function walletRow(tx: Pick<LedgerTx, "select">, owner: CaptureOwner, walletId: number) {
  const [row] = await tx.select().from(userWallets)
    .where(and(eq(userWallets.id, walletId), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType))).limit(1);
  return row ?? null;
}
