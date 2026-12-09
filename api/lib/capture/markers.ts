/**
 * What a user asked capture to ignore (decision 0033): a card or account by its last digits (a family member's card
 * on the same phone, a work card), or a phrase. The intake drops a matching message before anything of it is kept.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, inArray, like } from "drizzle-orm";
import { captureMarkers, userWallets } from "../../../db/schema";
import { CAPTURE_WALLET_KINDS, type CaptureWalletKind } from "../../../contracts/capture";
import { lockLedgerOwner } from "../../services/ledger-writer";
import { invalidateFinanceUserCache } from "../../services/finance-semantic-layer";
import { getDb } from "../../queries/connection";
import { asciiDigits } from "../anonymizer";
import { normalizeArabic } from "../unified-normalizer";
import { CAPTURE_CURRENCY_WORDS, type SignalReading } from "./intake";
import type { CaptureOwner } from "./devices";
import type { PreparedCaptureText } from "./privacy";
import { localInstruments } from "./instruments";

export const CAPTURE_IGNORE_KINDS = ["ignore_card", "ignore_phrase"] as const;
export type CaptureIgnoreKind = (typeof CAPTURE_IGNORE_KINDS)[number];

/** Markers one user may keep. */
export const CAPTURE_MARKERS_MAX = 30;

/** Words in nearly every bank message: ignoring one would hide everything. Built on first use (intake imports this). */
let tooCommon: Set<string> | null = null;
const TOO_COMMON = () =>
  (tooCommon ??= new Set(
    [...CAPTURE_CURRENCY_WORDS, "تم", "من", "في", "على", "الى", "خصم", "ايداع", "تحويل", "بطاقه", "بطاقتك", "حساب", "حسابك", "card", "account", "bank"].map(
      (word) => fold(word),
    ),
  ));

/** The form phrases are compared in: Arabic letters folded, digits as ASCII, lower case, single spaces. */
function fold(text: string): string {
  return normalizeArabic(asciiDigits(text)).toLowerCase().replace(/\s+/g, " ").trim();
}

/** A marker as stored, or why it is refused (an Arabic message for the user). */
export function markerValue(kind: CaptureIgnoreKind, raw: string): { value: string } | { error: string } {
  if (kind === "ignore_card") {
    const digits = asciiDigits(raw).replace(/\D/g, "");
    if (digits.length < 3 || digits.length > 4) return { error: "اكتب آخر 3 أو 4 أرقام من الكارت أو الحساب." };
    // Banks write three or four digits: the last three are what every message shares.
    return { value: digits.slice(-3) };
  }
  const value = fold(raw);
  if (value.length < 3) return { error: "الجملة قصيرة أوي، اكتب 3 حروف على الأقل." };
  if (value.length > 120) return { error: "الجملة طويلة أوي." };
  if (TOO_COMMON().has(value)) return { error: "الكلمة دي موجودة في كل رسايل البنوك، فهتخفي كل حاجة. اختار حاجة أوضح، زي اسم المحل." };
  return { value };
}

export interface CaptureIgnoreRules {
  cards: Set<string>;
  phrases: string[];
}

export async function captureIgnoreRulesOf(owner: CaptureOwner): Promise<CaptureIgnoreRules> {
  const rows = await getDb()
    .select({ kind: captureMarkers.kind, value: captureMarkers.value })
    .from(captureMarkers)
    .where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType)));
  return {
    cards: new Set(rows.filter((row) => row.kind === "ignore_card").map((row) => row.value)),
    phrases: rows.filter((row) => row.kind === "ignore_phrase").map((row) => row.value),
  };
}

/** Whether the user asked to ignore this message: its card or account, or a phrase in its text. */
export function isIgnored(rules: CaptureIgnoreRules, reading: Pick<SignalReading, "cardSuffix" | "accountSuffix">, text: string): boolean {
  for (const suffix of [reading.cardSuffix, reading.accountSuffix]) {
    if (suffix && rules.cards.has(suffix.slice(-3))) return true;
  }
  if (rules.phrases.length === 0) return false;
  const folded = fold(text);
  return rules.phrases.some((phrase) => folded.includes(phrase));
}

/** The privacy tokenizer can see a card the diagnostic shadow missed. Respect an explicit ignore before any model call. */
export function isPrivateIdentityIgnored(rules: CaptureIgnoreRules, prepared: PreparedCaptureText): boolean {
  return localInstruments(prepared).some((instrument) => rules.cards.has(instrument.suffix.slice(-3)));
}

export async function listCaptureMarkers(owner: CaptureOwner) {
  return getDb()
    .select({ id: captureMarkers.id, kind: captureMarkers.kind, value: captureMarkers.value, createdAt: captureMarkers.createdAt })
    .from(captureMarkers)
    .where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), inArray(captureMarkers.kind, [...CAPTURE_IGNORE_KINDS])))
    .orderBy(captureMarkers.id);
}

export async function walletBalanceKind(owner: CaptureOwner, walletId: number, reader: Pick<ReturnType<typeof getDb>, "select"> = getDb()): Promise<CaptureWalletKind> {
  const rows = await reader.select({ value: captureMarkers.value }).from(captureMarkers).where(and(
    eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "wallet_kind"), like(captureMarkers.value, `${walletId}:%`),
  ));
  if (rows.length !== 1) return "unknown";
  const kind = rows[0].value.split(":")[1];
  return CAPTURE_WALLET_KINDS.includes(kind as CaptureWalletKind) ? kind as CaptureWalletKind : "unknown";
}

export async function setWalletBalanceKind(owner: CaptureOwner, walletId: number, kind: CaptureWalletKind): Promise<void> {
  if (!Number.isSafeInteger(walletId) || walletId <= 0 || !CAPTURE_WALLET_KINDS.includes(kind)) throw new TRPCError({ code: "BAD_REQUEST", message: "اختار نوع المحفظة من الاختيارات." });
  await getDb().transaction(async (tx) => {
    await lockLedgerOwner(tx, owner);
    const [wallet] = await tx.select({ id: userWallets.id }).from(userWallets).where(and(eq(userWallets.id, walletId), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType)));
    if (!wallet) throw new TRPCError({ code: "NOT_FOUND", message: "المحفظة مش موجودة في حسابك." });
    await tx.delete(captureMarkers).where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "wallet_kind"), like(captureMarkers.value, `${walletId}:%`)));
    await tx.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind: "wallet_kind", value: `${walletId}:${kind}` });
  });
  await invalidateFinanceUserCache(owner.userId, owner.userType);
}

export async function addCaptureMarker(owner: CaptureOwner, kind: CaptureIgnoreKind, raw: string): Promise<{ id: number; value: string }> {
  const checked = markerValue(kind, raw);
  if ("error" in checked) throw new TRPCError({ code: "BAD_REQUEST", message: checked.error });
  const existing = await listCaptureMarkers(owner);
  const same = existing.find((row) => row.kind === kind && row.value === checked.value);
  if (same) return { id: same.id, value: same.value };
  if (existing.length >= CAPTURE_MARKERS_MAX) {
    throw new TRPCError({ code: "FORBIDDEN", message: `وصلت لأقصى عدد (${CAPTURE_MARKERS_MAX}). شيل حاجة قديمة الأول.` });
  }
  const [inserted] = await getDb().insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind, value: checked.value });
  return { id: Number((inserted as { insertId?: number }).insertId), value: checked.value };
}

export async function removeCaptureMarker(owner: CaptureOwner, id: number): Promise<void> {
  await getDb()
    .delete(captureMarkers)
    .where(and(eq(captureMarkers.id, id), eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType)));
}

/**
 * A word only one wallet's messages carry ("Credit", "Platinum", the wallet's own name), given when the person adds or
 * edits the wallet (decision 0068). Kept as `wallet_mark` `<walletId>:<folded word>`, like `wallet_kind`; a message that
 * carries the marks of exactly one wallet lands on it before the bank and digits are looked at.
 */
export const WALLET_MARK_MAX = 40;

/** The mark as stored, or why it is refused (an Arabic message for the person). */
export function walletMarkValue(raw: string): { value: string } | { error: string } {
  const value = fold(raw);
  if (value.length < 3) return { error: "العلامة قصيرة أوي، اكتب 3 حروف على الأقل." };
  if (value.length > WALLET_MARK_MAX) return { error: "العلامة طويلة أوي، اكتب كلمة أو اتنين بس." };
  if (TOO_COMMON().has(value)) return { error: "الكلمة دي موجودة في كل رسايل البنوك. اختار كلمة بتيجي في رسايل الكارت ده بس." };
  return { value };
}

/** Every wallet's mark, by wallet id. */
export async function walletMarksOf(owner: CaptureOwner, reader: Pick<ReturnType<typeof getDb>, "select"> = getDb()): Promise<Map<number, string>> {
  const rows = await reader.select({ value: captureMarkers.value }).from(captureMarkers)
    .where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "wallet_mark")));
  const marks = new Map<number, string>();
  for (const { value } of rows) {
    const split = value.indexOf(":");
    const id = Number(value.slice(0, split));
    if (split > 0 && Number.isSafeInteger(id) && id > 0) marks.set(id, value.slice(split + 1));
  }
  return marks;
}

/**
 * Replaces a wallet's mark (null or empty removes it), inside the caller's transaction. The caller has checked the
 * wallet is the person's. Throws a BAD_REQUEST the person can read when the word cannot tell messages apart.
 */
export async function setWalletMark(tx: Pick<ReturnType<typeof getDb>, "delete" | "insert">, owner: CaptureOwner, walletId: number, raw: string | null): Promise<void> {
  const checked = raw?.trim() ? walletMarkValue(raw) : null;
  if (checked && "error" in checked) throw new TRPCError({ code: "BAD_REQUEST", message: checked.error });
  await tx.delete(captureMarkers).where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), eq(captureMarkers.kind, "wallet_mark"), like(captureMarkers.value, `${walletId}:%`)));
  if (checked) await tx.insert(captureMarkers).values({ userId: owner.userId, userType: owner.userType, kind: "wallet_mark", value: `${walletId}:${checked.value}` });
}

/**
 * The one wallet whose mark the message carries; none, or two, give null (the bank and digits decide then). When two
 * marks are found, the one wallet among them of the message's own sender (`ofSender`) still wins.
 */
export function markedWallet(marks: Map<number, string>, text: string, ofSender: ReadonlySet<number> = new Set()): number | null {
  if (marks.size === 0) return null;
  const folded = fold(text);
  const found = [...marks].filter(([, mark]) => folded.includes(mark)).map(([id]) => id);
  if (found.length === 1) return found[0];
  const mine = found.filter((id) => ofSender.has(id));
  return mine.length === 1 ? mine[0] : null;
}
