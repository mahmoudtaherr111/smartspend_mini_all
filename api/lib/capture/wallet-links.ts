/**
 * What an account knows about its messages beyond its columns (decision 0069), kept in `capture_markers` like its
 * balance type and its mark (decision 0068), each value `<walletId>:<value>`:
 *   - `wallet_sender`: the folded sender id of an account made for a sender the catalog does not know;
 *   - `wallet_digits`: more last digits of the same account (a debit card joined to its account, a renewed card);
 *   - `wallet_auto`: `new` for an account made from messages until the person looks at it, then `seen`;
 *   - `wallet_limit`: a credit card's limit in pounds;
 *   - `credit_position`: `v2` when a credit card's balance is its position (what is owed is minus the balance). A
 *     credit card without it was saved when its balance meant the credit still available.
 * And one per person: `atm_cash` `on` or `off`, whether a withdrawal from a machine raises their cash account.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, like } from "drizzle-orm";
import { captureMarkers, userWallets } from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { OWN_MONEY_KINDS } from "../../../contracts/capture";
import type { CaptureOwner } from "./devices";
import { foldSender } from "./wallet-choice";

export const WALLET_LINK_KINDS = ["wallet_kind", "wallet_mark", "wallet_sender", "wallet_digits", "wallet_auto", "wallet_limit", "credit_position"] as const;
/** Kinds that describe accounts, not messages: kept when the person deletes what capture keeps. */
export const WALLET_FACT_KINDS: readonly string[] = [...WALLET_LINK_KINDS, "atm_cash"];
/** Most extra digit sets one account carries. */
export const WALLET_DIGITS_MAX = 6;

export interface WalletLinks {
  sender: string | null;
  extraDigits: string[];
  auto: "new" | "seen" | null;
  limit: number | null;
  creditPosition: boolean;
}

type Reader = Pick<ReturnType<typeof getDb>, "select">;
type Writer = Pick<ReturnType<typeof getDb>, "delete" | "insert">;

const emptyLinks = (): WalletLinks => ({ sender: null, extraDigits: [], auto: null, limit: null, creditPosition: false });

/** Every account's links, by account id. */
export async function walletLinksOf(owner: CaptureOwner, reader: Reader = getDb()): Promise<Map<number, WalletLinks>> {
  const rows = await reader.select({ kind: captureMarkers.kind, value: captureMarkers.value }).from(captureMarkers).where(and(
    eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType),
    inArray(captureMarkers.kind, ["wallet_sender", "wallet_digits", "wallet_auto", "wallet_limit", "credit_position"]),
  ));
  const links = new Map<number, WalletLinks>();
  for (const { kind, value } of rows) {
    const split = value.indexOf(":");
    const id = Number(value.slice(0, split));
    if (split <= 0 || !Number.isSafeInteger(id) || id <= 0) continue;
    const rest = value.slice(split + 1);
    const entry = links.get(id) ?? emptyLinks();
    if (kind === "wallet_sender" && rest) entry.sender = rest;
    else if (kind === "wallet_digits" && /^\d{3,4}$/.test(rest) && !entry.extraDigits.includes(rest)) entry.extraDigits.push(rest);
    else if (kind === "wallet_auto" && (rest === "new" || rest === "seen")) entry.auto = entry.auto === "seen" ? "seen" : rest;
    else if (kind === "wallet_limit" && /^\d{1,10}(?:\.\d{1,2})?$/.test(rest)) entry.limit = Number(rest);
    else if (kind === "credit_position" && rest === "v2") entry.creditPosition = true;
    links.set(id, entry);
  }
  return links;
}

const ofWallet = (owner: CaptureOwner, kind: string, walletId: number) => and(
  eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, kind), like(captureMarkers.value, `${walletId}:%`),
);

async function replace(tx: Writer, owner: CaptureOwner, kind: string, walletId: number, value: string | null): Promise<void> {
  await tx.delete(captureMarkers).where(ofWallet(owner, kind, walletId));
  if (value !== null) await tx.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind, value: `${walletId}:${value}`.slice(0, 120) });
}

/** The sender id an account's messages come from (folded); null removes it. */
export async function setWalletSender(tx: Writer, owner: CaptureOwner, walletId: number, sender: string | null): Promise<void> {
  await replace(tx, owner, "wallet_sender", walletId, sender ? foldSender(sender) : null);
}

/** The digits of an account beyond its own column, replaced as a whole. */
export async function setWalletDigits(tx: Writer, owner: CaptureOwner, walletId: number, digits: string[]): Promise<void> {
  const clean = [...new Set(digits.map((value) => value.replace(/\D/g, "")).filter((value) => /^\d{3,4}$/.test(value)))];
  if (clean.length > WALLET_DIGITS_MAX) throw new TRPCError({ code: "BAD_REQUEST", message: `الحساب الواحد ياخد ${WALLET_DIGITS_MAX} أرقام بالكتير.` });
  await tx.delete(captureMarkers).where(ofWallet(owner, "wallet_digits", walletId));
  if (clean.length) await tx.insert(captureMarkers).values(clean.map((value) => ({ userId: owner.userId, userType: owner.userType, kind: "wallet_digits", value: `${walletId}:${value}` })));
}

/** One more set of digits on an account, when it has room and does not hold it already. */
export async function addWalletDigits(tx: Writer & Reader, owner: CaptureOwner, walletId: number, digits: string): Promise<void> {
  if (!/^\d{3,4}$/.test(digits)) return;
  const rows = await tx.select({ value: captureMarkers.value }).from(captureMarkers).where(ofWallet(owner, "wallet_digits", walletId));
  if (rows.length >= WALLET_DIGITS_MAX || rows.some((row) => row.value === `${walletId}:${digits}`)) return;
  await tx.insert(captureMarkers).ignore().values({ userId: owner.userId, userType: owner.userType, kind: "wallet_digits", value: `${walletId}:${digits}` });
}

export async function setWalletAuto(tx: Writer, owner: CaptureOwner, walletId: number, state: "new" | "seen" | null): Promise<void> {
  await replace(tx, owner, "wallet_auto", walletId, state);
}

/** A credit card's limit in pounds; null removes it. */
export async function setWalletLimit(tx: Writer, owner: CaptureOwner, walletId: number, limit: string | null): Promise<void> {
  await replace(tx, owner, "wallet_limit", walletId, limit && Number(limit) > 0 ? Number(limit).toFixed(2) : null);
}

/** Whether a credit card's balance is its position (minus what is owed). */
export async function setCreditPosition(tx: Writer, owner: CaptureOwner, walletId: number, on: boolean): Promise<void> {
  await replace(tx, owner, "credit_position", walletId, on ? "v2" : null);
}

/** What an account's balance means: its kind, whether the balance is a debt, and a credit card's limit. */
export interface WalletFacts {
  kind: string | null;
  creditPosition: boolean;
  limit: number | null;
}

export async function walletFactsOf(owner: CaptureOwner, walletId: number, reader: Reader = getDb()): Promise<WalletFacts> {
  const [row] = await reader.select({ value: captureMarkers.value }).from(captureMarkers).where(ofWallet(owner, "wallet_kind", walletId));
  const links = (await walletLinksOf(owner, reader)).get(walletId);
  return { kind: row ? row.value.slice(row.value.indexOf(":") + 1) : null, creditPosition: Boolean(links?.creditPosition), limit: links?.limit ?? null };
}

export async function restoreWalletFacts(tx: Writer, owner: CaptureOwner, walletId: number, facts: WalletFacts): Promise<void> {
  await replace(tx, owner, "wallet_kind", walletId, facts.kind);
  await setCreditPosition(tx, owner, walletId, facts.creditPosition);
  await setWalletLimit(tx, owner, walletId, facts.limit === null ? null : String(facts.limit));
}

/** Everything about one account in the markers: when it is deleted, or merged into another. */
export async function removeWalletLinks(tx: Writer, owner: CaptureOwner, walletId: number): Promise<void> {
  await tx.delete(captureMarkers).where(and(
    eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType),
    inArray(captureMarkers.kind, [...WALLET_LINK_KINDS]), like(captureMarkers.value, `${walletId}:%`),
  ));
}

/** Whether a withdrawal from a machine raises the person's cash account: null until they answer once. */
export async function atmCashSetting(owner: CaptureOwner, reader: Reader = getDb()): Promise<boolean | null> {
  const [row] = await reader.select({ value: captureMarkers.value }).from(captureMarkers)
    .where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "atm_cash"))).limit(1);
  return row ? row.value === "on" : null;
}

export async function setAtmCashSetting(tx: Writer, owner: CaptureOwner, on: boolean): Promise<void> {
  await tx.delete(captureMarkers).where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "atm_cash")));
  await tx.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind: "atm_cash", value: on ? "on" : "off" });
}

/**
 * The balance a bank message sets on an account, or null when it sets none: the person's own money as the message
 * says it; a credit card's position from the credit the message says is available, when its limit is known.
 */
export function balanceFromMessage(kind: string, links: WalletLinks | undefined, value: number): string | null {
  if ((OWN_MONEY_KINDS as readonly string[]).includes(kind)) return value.toFixed(2);
  if (kind === "credit" && links?.creditPosition && links.limit !== null && value >= 0 && value <= links.limit) return (value - links.limit).toFixed(2);
  return null;
}

type Tx = Reader & Writer & Pick<ReturnType<typeof getDb>, "update">;

/** The `balance_source` of an account the app opened at zero by itself; it goes when anyone gives a balance. */
export const OPENED_AT_ZERO = "opened";

/** Whether somebody gave an account's balance: the person, the assistant or a bank message. */
export function balanceGiven(wallet: { balance: string | null; balanceObservedAt: Date | null; balanceSource: string | null }): boolean {
  if (wallet.balance === null || wallet.balanceSource === OPENED_AT_ZERO) return false;
  return wallet.balanceObservedAt !== null || Number(wallet.balance) !== 0;
}

/**
 * The person's cash kept by hand: the oldest account of the cash kind tied to no sender, no digits and no word.
 * With `make`, one named «كاش» is added when there is none: zero from just before `since`, so every withdrawal from
 * then on moves it (an account whose balance was never given is moved by nothing).
 */
export async function cashAccountOf(tx: Tx, owner: CaptureOwner, make: boolean, since: Date = new Date()): Promise<number | null> {
  const wallets = await tx.select({ id: userWallets.id, source: userWallets.captureSourceSlug, digits: userWallets.lastFourDigits }).from(userWallets)
    .where(and(eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType))).orderBy(userWallets.id);
  const markers = await tx.select({ kind: captureMarkers.kind, value: captureMarkers.value }).from(captureMarkers).where(and(
    eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), inArray(captureMarkers.kind, ["wallet_kind", "wallet_mark", "wallet_sender", "wallet_digits"]),
  ));
  const idOf = (value: string) => Number(value.slice(0, value.indexOf(":")));
  const cash = new Set(markers.filter((row) => row.kind === "wallet_kind" && row.value.endsWith(":cash")).map((row) => idOf(row.value)));
  const tied = new Set(markers.filter((row) => row.kind !== "wallet_kind").map((row) => idOf(row.value)));
  const found = wallets.find((wallet) => cash.has(wallet.id) && !wallet.source && !wallet.digits && !tied.has(wallet.id));
  if (found) return found.id;
  if (!make) return null;
  const [inserted] = await tx.insert(userWallets).values({
    userId: owner.userId, userType: owner.userType, name: "كاش", provider: "Cash",
    balance: "0.00", balanceObservedAt: new Date(since.getTime() - 1000), balanceSource: OPENED_AT_ZERO,
  });
  const id = Number((inserted as { insertId?: number }).insertId);
  await tx.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind: "wallet_kind", value: `${id}:cash` });
  return id;
}
