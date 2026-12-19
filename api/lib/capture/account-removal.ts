/**
 * An account the person deletes, or says is not theirs (decision 0084).
 *
 * `deleteWalletInTx` deletes one account inside the caller's transaction: what capture knows about it, its place as
 * the other side of moves, and the account its rows name. `wallet.deleteWallet` and «مش بتاعي» share it.
 *
 * «مش بتاعي» names a card or account the way accounts are named (`IgnoreTarget`): who sends its messages, its last
 * digits, its word, or every message of that sender when it has neither. It starts from one of the person's accounts,
 * a transaction recorded from a bank message, or digits typed in the settings with their bank. `ignorePreview` says
 * how many rows were recorded from it and how much went out and came in; `ignoreAccount` adds its rules and, when the
 * person asked, removes those rows through the ledger writer and then the account, in one transaction.
 */
import { TRPCError } from "@trpc/server";
import { and, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { captureEvents, captureMarkers, expenses, userWallets } from "../../../db/schema";
import { getDb } from "../../queries/connection";
import { afterLedgerWrite, deleteLedgerEntryInTx, lockLedgerOwner, type LedgerTx } from "../../services/ledger-writer";
import { bumpFinanceCacheGen } from "../../services/finance-semantic-layer";
import { counterWalletSql, ledgerMovementSql } from "../../services/ledger-semantics";
import { getCaptureCatalog, type CaptureCatalog } from "./catalog";
import type { CaptureOwner } from "./devices";
import { declineKeyOf, messageKeyOf } from "./accounts-from-messages";
import { CAPTURE_IGNORE_KINDS, CAPTURE_MARKERS_MAX, IGNORE_FULL_MESSAGE, ignoreRuleBody, ignoreRuleValue, walletMarksOf, type CaptureIgnoreKind } from "./markers";
import { holdsDigits, sameDigits, senderHead } from "./wallet-choice";
import { removeWalletLinks, setWalletAuto, walletLinksOf } from "./wallet-links";

/** Most rows «مش بتاعي» removes at once; past it the person keeps them and deletes what they want by hand. */
export const IGNORE_REMOVE_MAX = 500;
/** How far back rows recorded with no account are looked for. */
const EVENTS_LOOKED_AT = 2000;
const FEE_ROW = /^cap:e\d+:fee$/;

type Reader = Pick<LedgerTx, "select">;

/**
 * Deletes one of the person's accounts inside the caller's transaction (the person is locked). With `decline`, an
 * account made from messages is never made again (decision 0069); «مش بتاعي» needs no such row, its messages are
 * ignored instead.
 */
export async function deleteWalletInTx(tx: LedgerTx, owner: CaptureOwner, walletId: number, options: { decline: boolean }): Promise<void> {
  const mineWallet = and(eq(userWallets.id, walletId), eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType));
  const mineRows = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
  if (options.decline) {
    const links = (await walletLinksOf(owner, tx)).get(walletId);
    if (links?.auto) {
      const [row] = await tx.select({ source: userWallets.captureSourceSlug, digits: userWallets.lastFourDigits }).from(userWallets).where(mineWallet);
      const key = row ? declineKeyOf({ sourceSlug: row.source, sender: row.source ? null : links.sender }, row.digits) : null;
      if (key) await tx.insert(captureMarkers).ignore().values({ userId: owner.userId, userType: owner.userType, kind: "no_wallet", value: key });
    }
  }
  await removeWalletLinks(tx, owner, walletId);
  await tx.update(expenses).set({ parsedMetadata: sql`JSON_REMOVE(${expenses.parsedMetadata}, '$.financial.counterWalletId')` })
    .where(and(mineRows, sql`${counterWalletSql} = ${walletId}`));
  // The rows stay, with no account.
  await tx.update(expenses).set({ walletId: null }).where(and(mineRows, eq(expenses.walletId, walletId)));
  await tx.delete(userWallets).where(mineWallet);
}

/** Where «مش بتاعي» starts: an account, a transaction from a bank message, or digits typed with their bank. */
export type IgnoreTargetInput =
  | { walletId: number }
  | { expenseId: number }
  | { digits: string; sourceSlug?: string | null };

/** A card or account that is not the person's, named as its messages name it. */
export interface IgnoreTarget {
  /** The person's account for it, when there is one: removing the past removes it too. */
  walletId: number | null;
  walletName: string | null;
  /** Who sends its messages (`senderHead`); null for any bank. */
  head: string | null;
  digits: string[];
  /** The account's own word (decision 0068). */
  mark: string | null;
}

/** Neither digits nor a word: every message of that sender. */
const wholeSender = (target: IgnoreTarget) => !!target.head && target.digits.length === 0 && !target.mark;

interface WalletIdentity {
  id: number;
  name: string;
  head: string | null;
  digits: string[];
  mark: string | null;
}

async function walletIdentities(tx: Reader, owner: CaptureOwner): Promise<WalletIdentity[]> {
  const rows = await tx.select({ id: userWallets.id, name: userWallets.name, lastFourDigits: userWallets.lastFourDigits, captureSourceSlug: userWallets.captureSourceSlug })
    .from(userWallets).where(and(eq(userWallets.userId, owner.userId), eq(userWallets.userType, owner.userType)));
  const links = await walletLinksOf(owner, tx);
  const marks = await walletMarksOf(owner, tx);
  return rows.map((row) => {
    const link = links.get(row.id);
    return {
      id: row.id,
      name: row.name,
      head: senderHead(row.captureSourceSlug, link?.sender),
      digits: [...new Set([row.lastFourDigits, ...(link?.extraDigits ?? [])].filter((digits): digits is string => !!digits).map((digits) => digits.slice(-4)))],
      mark: marks.get(row.id) ?? null,
    };
  });
}

const holds = (wallet: WalletIdentity, digits: string) => holdsDigits({ lastFourDigits: null, extraDigits: wallet.digits }, digits);
const refuse = (message: string, code: "BAD_REQUEST" | "NOT_FOUND" = "BAD_REQUEST") => new TRPCError({ code, message });

async function resolveTarget(tx: Reader, owner: CaptureOwner, input: IgnoreTargetInput, catalog: CaptureCatalog, wallets: WalletIdentity[]): Promise<IgnoreTarget> {
  const ofWallet = (id: number): IgnoreTarget => {
    const wallet = wallets.find((item) => item.id === id);
    if (!wallet) throw refuse("الحساب ده مش موجود في حسابك.", "NOT_FOUND");
    if (!wallet.head && wallet.digits.length === 0 && !wallet.mark) {
      throw refuse("الحساب ده مش مربوط برسايل بنك، فمفيش رسايل نتجاهلها. لو مش بتاعك امسحه.");
    }
    return { walletId: wallet.id, walletName: wallet.name, head: wallet.head, digits: wallet.digits, mark: wallet.mark };
  };

  if ("walletId" in input) return ofWallet(input.walletId);

  if ("expenseId" in input) {
    const [row] = await tx.select({ walletId: expenses.walletId, meta: expenses.parsedMetadata }).from(expenses)
      .where(and(eq(expenses.id, input.expenseId), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType)));
    if (!row) throw refuse("العملية دي مش موجودة.", "NOT_FOUND");
    const account = row.walletId ? wallets.find((wallet) => wallet.id === row.walletId) : undefined;
    if (account && (account.head || account.digits.length || account.mark)) return ofWallet(account.id);
    const eventId = (row.meta as { capture?: { eventId?: unknown } } | null)?.capture?.eventId;
    const [event] = typeof eventId === "number"
      ? await tx.select({ sourceSlug: captureEvents.sourceSlug, card: captureEvents.cardSuffix, account: captureEvents.accountSuffix, reading: captureEvents.reading })
        .from(captureEvents).where(and(eq(captureEvents.id, eventId), eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType)))
      : [];
    if (!event) throw refuse("العملية دي مش جاية من رسالة بنك.");
    const sender = (event.reading as { sender?: unknown } | null)?.sender;
    const key = messageKeyOf(catalog, event.sourceSlug, typeof sender === "string" ? sender : null);
    const head = senderHead(key.sourceSlug, key.sender);
    const digits = (event.card ?? event.account)?.slice(-4) ?? null;
    if (!head && !digits) throw refuse("الرسالة دي مفيهاش اسم بنك ولا رقم كارت نعرفها بيهم. اتجاهلها بكلمة من إعدادات رسايل البنك.");
    return { walletId: null, walletName: null, head, digits: digits ? [digits] : [], mark: null };
  }

  // Typed in the settings: the digits, and the bank when the person picked one.
  const checked = ignoreRuleBody("ignore_card", input.digits);
  if ("error" in checked) throw refuse(checked.error);
  let head: string | null = null;
  if (input.sourceSlug) {
    const source = catalog.sources.find((item) => item.slug === input.sourceSlug);
    if (!source) throw refuse("اختار البنك من القايمة.");
    head = source.slug;
  }
  // An account of the person's that holds those digits is that card: «مش بتاعي» is about it.
  const holders = wallets.filter((wallet) => (head === null || wallet.head === null || wallet.head === head) && holds(wallet, checked.body));
  if (holders.length === 1) return ofWallet(holders[0].id);
  if (holders.length > 1) throw refuse("الأرقام دي على أكتر من حساب عندك. افتح الحساب اللي مش بتاعك واختار «مش بتاعي» من هناك.");
  return { walletId: null, walletName: null, head, digits: [checked.body], mark: null };
}

/** Refuses a rule that would hide the person's own messages. */
function assertSafe(target: IgnoreTarget, wallets: WalletIdentity[]): void {
  const others = wallets.filter((wallet) => wallet.id !== target.walletId);
  const sameSender = (wallet: WalletIdentity) => target.head === null || wallet.head === null || wallet.head === target.head;
  for (const digits of target.digits) {
    const other = others.find((wallet) => sameSender(wallet) && holds(wallet, digits));
    if (other) throw refuse(`الأرقام ${digits} بتاعة حساب تاني عندك (${other.name})، فمش هنتجاهلها.`);
  }
  if (wholeSender(target) && others.some((wallet) => wallet.head === target.head)) {
    throw refuse("عندك حساب تاني رسايله جاية من نفس الراسل، فمش هنقدر نتجاهل كل رسايله. اكتب كلمة بتيجي في رسايل الكارت ده بس من إعدادات رسايل البنك.");
  }
}

function rulesOf(target: IgnoreTarget): Array<{ kind: CaptureIgnoreKind; value: string }> {
  if (wholeSender(target)) return [{ kind: "ignore_card", value: ignoreRuleValue(target.head, "") }];
  return [
    ...target.digits.map((digits) => ({ kind: "ignore_card" as const, value: ignoreRuleValue(target.head, digits) })),
    ...(target.mark ? [{ kind: "ignore_phrase" as const, value: ignoreRuleValue(target.head, target.mark) }] : []),
  ];
}

interface PastRows {
  /** Every row to remove: payments first, then any fee row its payment did not take with it. */
  ids: number[];
  /** Payments, without the fee rows bundled with them. */
  count: number;
  moneyOut: number;
  moneyIn: number;
}

/**
 * What was recorded from the card: every row of its account, and rows recorded from its messages that landed on no
 * account. A word cannot find rows: bank text never enters the ledger.
 */
async function pastOf(tx: Reader, owner: CaptureOwner, target: IgnoreTarget, catalog: CaptureCatalog): Promise<PastRows> {
  const mineRows = and(eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType));
  const columns = { id: expenses.id, amount: expenses.amount, movement: ledgerMovementSql, request: expenses.clientRequestId };
  const found = new Map<number, { id: number; amount: string; movement: string | null; request: string | null }>();
  if (target.walletId) {
    for (const row of await tx.select(columns).from(expenses).where(and(mineRows, eq(expenses.walletId, target.walletId)))) found.set(row.id, row);
  }
  const events = await tx.select({
    expenseId: captureEvents.expenseId,
    sourceSlug: captureEvents.sourceSlug,
    card: captureEvents.cardSuffix,
    account: captureEvents.accountSuffix,
    sender: sql<string | null>`JSON_UNQUOTE(JSON_EXTRACT(${captureEvents.reading}, '$.sender'))`,
  }).from(captureEvents)
    .where(and(eq(captureEvents.userId, owner.userId), eq(captureEvents.userType, owner.userType), eq(captureEvents.status, "recorded"), isNotNull(captureEvents.expenseId)))
    .orderBy(desc(captureEvents.id))
    .limit(EVENTS_LOOKED_AT);
  const whole = wholeSender(target);
  const loose = events.filter((event) => {
    const key = messageKeyOf(catalog, event.sourceSlug, event.sender && event.sender !== "null" ? event.sender : null);
    const head = senderHead(key.sourceSlug, key.sender);
    if (whole) return head === target.head;
    if (target.head !== null && head !== null && head !== target.head) return false;
    const suffix = event.card ?? event.account;
    return !!suffix && target.digits.some((digits) => sameDigits(digits, suffix));
  }).map((event) => event.expenseId!).filter((id) => !found.has(id));
  if (loose.length) {
    for (const row of await tx.select(columns).from(expenses).where(and(mineRows, inArray(expenses.id, loose), isNull(expenses.walletId)))) found.set(row.id, row);
  }
  const rows = [...found.values()].sort((a, b) => a.id - b.id);
  const payments = rows.filter((row) => !FEE_ROW.test(row.request ?? ""));
  const sum = (movement: string) => rows.filter((row) => row.movement === movement).reduce((total, row) => total + Math.abs(Number(row.amount)), 0);
  return {
    ids: [...payments, ...rows.filter((row) => FEE_ROW.test(row.request ?? ""))].map((row) => row.id),
    count: payments.length,
    moneyOut: sum("out"),
    moneyIn: sum("in"),
  };
}

/** What the sheet shows before the person decides. */
export interface IgnorePreview {
  walletId: number | null;
  walletName: string | null;
  sourceSlug: string | null;
  /** The folded sender id, when the catalog does not know who sends its messages. */
  sender: string | null;
  digits: string[];
  mark: string | null;
  wholeSender: boolean;
  past: { count: number; moneyOut: string; moneyIn: string };
}

function described(target: IgnoreTarget, past: PastRows): IgnorePreview {
  return {
    walletId: target.walletId,
    walletName: target.walletName,
    sourceSlug: target.head && !target.head.startsWith("s:") ? target.head : null,
    sender: target.head?.startsWith("s:") ? target.head.slice(2) : null,
    digits: target.digits,
    mark: target.mark,
    wholeSender: wholeSender(target),
    past: { count: past.count, moneyOut: past.moneyOut.toFixed(2), moneyIn: past.moneyIn.toFixed(2) },
  };
}

export async function ignorePreview(owner: CaptureOwner, input: IgnoreTargetInput): Promise<IgnorePreview> {
  const catalog = await getCaptureCatalog();
  const db = getDb();
  const wallets = await walletIdentities(db, owner);
  const target = await resolveTarget(db, owner, input, catalog, wallets);
  assertSafe(target, wallets);
  return described(target, await pastOf(db, owner, target, catalog));
}

/**
 * Ignores the card from now on and, when `removePast`, removes what was recorded from it and its account. One
 * transaction: a refusal (too many rows, too many rules) changes nothing.
 */
export async function ignoreAccount(owner: CaptureOwner, input: IgnoreTargetInput, removePast: boolean): Promise<{ added: number; removed: number; walletRemoved: boolean }> {
  const catalog = await getCaptureCatalog();
  const result = await getDb().transaction(async (tx) => {
    await lockLedgerOwner(tx, owner);
    const wallets = await walletIdentities(tx, owner);
    const target = await resolveTarget(tx, owner, input, catalog, wallets);
    assertSafe(target, wallets);

    const kept = await tx.select({ kind: captureMarkers.kind, value: captureMarkers.value }).from(captureMarkers)
      .where(and(eq(captureMarkers.userId, owner.userId), eq(captureMarkers.userType, owner.userType), inArray(captureMarkers.kind, [...CAPTURE_IGNORE_KINDS])));
    const existing = new Set(kept.map((row) => `${row.kind}\n${row.value}`));
    const fresh = rulesOf(target).filter((rule) => !existing.has(`${rule.kind}\n${rule.value}`));
    if (existing.size + fresh.length > CAPTURE_MARKERS_MAX) throw new TRPCError({ code: "FORBIDDEN", message: IGNORE_FULL_MESSAGE });
    if (fresh.length) await tx.insert(captureMarkers).values(fresh.map((rule) => ({ userId: owner.userId, userType: owner.userType, ...rule })));

    let removed = 0;
    if (removePast) {
      const past = await pastOf(tx, owner, target, catalog);
      if (past.count > IGNORE_REMOVE_MAX) {
        throw refuse(`فيه أكتر من ${IGNORE_REMOVE_MAX} عملية من الكارت ده. اتجاهله من غير ما تمسح القديم، وامسح اللي عايزه من سجلك.`);
      }
      for (const id of past.ids) {
        // A payment takes its fee row with it.
        const [still] = await tx.select({ id: expenses.id, request: expenses.clientRequestId }).from(expenses)
          .where(and(eq(expenses.id, id), eq(expenses.userId, owner.userId), eq(expenses.userType, owner.userType))).limit(1);
        if (!still) continue;
        await deleteLedgerEntryInTx(tx, owner, id);
        if (!FEE_ROW.test(still.request ?? "")) removed++;
      }
      if (target.walletId) await deleteWalletInTx(tx, owner, target.walletId, { decline: false });
    } else if (target.walletId && (await walletLinksOf(owner, tx)).get(target.walletId)?.auto === "new") {
      // Kept with its rows: no longer a new account to look at.
      await setWalletAuto(tx, owner, target.walletId, "seen");
    }
    return { added: fresh.length, removed, walletRemoved: removePast && target.walletId !== null };
  });
  if (result.removed > 0 || result.walletRemoved) {
    await afterLedgerWrite(owner);
    await bumpFinanceCacheGen(owner.userId, owner.userType as "oauth" | "local");
  }
  return result;
}
