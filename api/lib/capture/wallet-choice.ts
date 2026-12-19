/**
 * Which of the person's accounts a captured payment belongs to (decisions 0063, 0068 and 0069). A message is keyed by
 * who sent it: a catalog source ("cib", "vodafone_cash"), or, when the catalog does not know the sender, the sender id
 * as the phone gave it ("Orange Cash"). An account may name that key, its card's or account's last digits (more than
 * one set: a debit card joined to its account, a renewed card), and a word only its messages carry (its mark). In order:
 *   0. the one account whose mark the message carries (found at intake, where the text still is: `markedWallet`);
 *   1. with digits in the message: the account of that key with those digits; else an account naming no key with
 *      those digits; with no key at all (an iPhone shortcut that passed no sender), any account with those digits;
 *      an account of that key that has no digits of its own may be this card: ask;
 *   2. with no digits (Vodafone Cash, a bank's transfer line): the one account of that key;
 *   3. a way to pay's own message (InstaPay, Fawry: a rail) never makes an account: its one bank account, else ask.
 * Two candidates on one tier, or none while an account tied to nothing could be it, is a question for the person:
 * «من أنهي حساب؟», asked once, because the answer teaches that account the key and the digits. When nothing fits and
 * nothing could, a key the caller allows (`mayCreate`) makes a new account (`create`).
 *
 * Cash kept by hand (`manualOnly`) is never a message's account and never makes a message ask. Digits are compared
 * on four when both sides have four, else on the last three. Pure; the caller loads the accounts.
 */
export interface WalletForChoice {
  id: number;
  lastFourDigits: string | null;
  captureSourceSlug: string | null;
  /** The folded sender id of an account made for a sender the catalog does not know (`wallet_sender`). */
  sender?: string | null;
  /** More digits of the same account (`wallet_digits`). */
  extraDigits?: string[];
  /** The account has a mark (`wallet_mark`), so it is tied to its messages even without a key or digits. */
  marked?: boolean;
  /** Cash the person keeps by hand: no message is ever its own. */
  manualOnly?: boolean;
  /** A bank account or a debit card: where a rail's message (InstaPay's own) lands when it is the only one. */
  bankLike?: boolean;
}

export interface MessageForChoice {
  sourceSlug: string | null;
  /** The sender id as the phone gave it; folded here. */
  sender?: string | null;
  /** The card's or account's last digits the message names. */
  suffix: string | null;
  markedWalletId?: number | null;
  /** The message comes from a way to pay itself (catalog kind payment_network). */
  rail?: boolean;
  /** Nothing fitting may make a new account of this key (the caller checked the reading and the person's no). */
  mayCreate?: boolean;
}

export interface WalletChoice {
  walletId: number | null;
  /** Ask the person which account it was. */
  ask: boolean;
  /** Make a new account of the message's key. */
  create?: boolean;
}

/** A sender id as it is compared: lower case, letters and digits only ("VF-Cash" and "vf cash" are one sender). */
export function foldSender(sender: string | null | undefined): string | null {
  const folded = (sender ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  return folded.length >= 2 ? folded.slice(0, 40) : null;
}

/**
 * Who sent a message, as the key a declined account and an ignored card are kept by: the catalog source's slug, else
 * `s:` and the folded sender id; null when neither is known.
 */
export function senderHead(sourceSlug: string | null | undefined, sender: string | null | undefined): string | null {
  if (sourceSlug) return sourceSlug;
  const folded = foldSender(sender);
  return folded ? `s:${folded}` : null;
}

export function sameDigits(walletDigits: string | null | undefined, suffix: string | null): boolean {
  if (!walletDigits || !suffix) return false;
  const length = walletDigits.length >= 4 && suffix.length >= 4 ? 4 : 3;
  return walletDigits.slice(-length) === suffix.slice(-length);
}

/** Whether any of the account's digits are the message's. */
export function holdsDigits(wallet: Pick<WalletForChoice, "lastFourDigits" | "extraDigits">, suffix: string | null): boolean {
  return sameDigits(wallet.lastFourDigits, suffix) || (wallet.extraDigits ?? []).some((digits) => sameDigits(digits, suffix));
}

const noDigits = (wallet: WalletForChoice) => !wallet.lastFourDigits && !(wallet.extraDigits?.length);

export function chooseWallet(all: WalletForChoice[], message: MessageForChoice): WalletChoice {
  const wallets = all.filter((wallet) => !wallet.manualOnly);
  const { sourceSlug, suffix } = message;
  const sender = foldSender(message.sender);
  const hasKey = !!sourceSlug || !!sender;
  const nothing: WalletChoice = { walletId: null, ask: false, ...(message.mayCreate && hasKey && !message.rail ? { create: true } : {}) };
  if (wallets.length === 0) return nothing;
  // The person said which word only this account's messages carry: that beats any guess from the key and digits.
  if (message.markedWalletId != null && wallets.some((wallet) => wallet.id === message.markedWalletId)) return { walletId: message.markedWalletId, ask: false };

  const one = (list: WalletForChoice[]): WalletChoice | null =>
    list.length === 1 ? { walletId: list[0].id, ask: false } : list.length > 1 ? { walletId: null, ask: true } : null;
  const keyed = (wallet: WalletForChoice) => (!!sourceSlug && wallet.captureSourceSlug === sourceSlug) || (!!sender && !!wallet.sender && wallet.sender === sender);
  const unkeyed = (wallet: WalletForChoice) => !wallet.captureSourceSlug && !wallet.sender;
  // Nothing fits on its own: worth asking only when an account tied to nothing could be this one.
  const loose = wallets.some((wallet) => unkeyed(wallet) && noDigits(wallet) && !wallet.marked);

  if (message.rail) {
    // An account made for this way to pay before it stopped being one keeps its messages.
    const own = one(wallets.filter(keyed));
    if (own) return own;
    if (suffix) {
      const byDigits = one(wallets.filter((wallet) => holdsDigits(wallet, suffix)));
      if (byDigits) return byDigits;
    }
    // Only InstaPay moves money from a bank account; a cash network's receipt (Fawry, Aman) is no bank's.
    if (sourceSlug !== "instapay") return { walletId: null, ask: loose };
    const banks = wallets.filter((wallet) => wallet.bankLike);
    return one(banks) ?? { walletId: null, ask: loose };
  }

  if (suffix) {
    if (hasKey) {
      const chosen = one(wallets.filter((wallet) => keyed(wallet) && holdsDigits(wallet, suffix)))
        ?? one(wallets.filter((wallet) => unkeyed(wallet) && holdsDigits(wallet, suffix)));
      if (chosen) return chosen;
      // An account of this sender with no digits of its own may be this very card: never guess, ask once.
      if (wallets.some((wallet) => keyed(wallet) && noDigits(wallet) && !wallet.marked)) return { walletId: null, ask: true };
    } else {
      const chosen = one(wallets.filter((wallet) => holdsDigits(wallet, suffix)));
      if (chosen) return chosen;
    }
  } else if (hasKey) {
    const chosen = one(wallets.filter(keyed));
    if (chosen) return chosen;
  }
  return loose ? { walletId: null, ask: true } : nothing;
}
