/**
 * Which of the person's wallets a captured payment belongs to (decision 0063). A wallet may say which bank or wallet
 * its messages come from (`user_wallets.capture_source_slug`), the card's or account's last digits, and a word only its
 * messages carry (its mark, decision 0068). In order:
 *   0. the one wallet whose mark the message carries (found at intake, where the text still is: `markedWallet`);
 *   1. the same source and the same digits;
 *   2. the same digits on a wallet that names no source;
 *   3. no digits in the message (Vodafone Cash, InstaPay): the one wallet of that source.
 * Two candidates on one tier, or none while an unlinked wallet could be it, is a question for the person:
 * «من أنهي حساب؟», asked once, because the answer links that wallet to the source (and its digits).
 *
 * Digits are compared on four when both sides have four, else on the last three. Pure; the caller loads the wallets.
 */
export interface WalletForChoice {
  id: number;
  lastFourDigits: string | null;
  captureSourceSlug: string | null;
  /** The wallet has a mark (`wallet_mark`), so it is tied to its messages even without a source or digits. */
  marked?: boolean;
}

export interface WalletChoice {
  walletId: number | null;
  /** Ask the person which wallet it was. */
  ask: boolean;
}

export function sameDigits(walletDigits: string | null, suffix: string | null): boolean {
  if (!walletDigits || !suffix) return false;
  const length = walletDigits.length >= 4 && suffix.length >= 4 ? 4 : 3;
  return walletDigits.slice(-length) === suffix.slice(-length);
}

export function chooseWallet(wallets: WalletForChoice[], sourceSlug: string | null, suffix: string | null, markedWalletId: number | null = null): WalletChoice {
  if (!wallets.length) return { walletId: null, ask: false };
  // The person said which word only this wallet's messages carry: that beats any guess from the bank or digits.
  if (markedWalletId !== null && wallets.some((wallet) => wallet.id === markedWalletId)) return { walletId: markedWalletId, ask: false };
  const one = (list: WalletForChoice[]): WalletChoice | null =>
    list.length === 1 ? { walletId: list[0].id, ask: false } : list.length > 1 ? { walletId: null, ask: true } : null;
  if (suffix) {
    const bySourceAndDigits = sourceSlug ? wallets.filter((wallet) => wallet.captureSourceSlug === sourceSlug && sameDigits(wallet.lastFourDigits, suffix)) : [];
    const byDigits = wallets.filter((wallet) => !wallet.captureSourceSlug && sameDigits(wallet.lastFourDigits, suffix));
    const chosen = one(bySourceAndDigits) ?? one(byDigits);
    if (chosen) return chosen;
  } else if (sourceSlug) {
    const chosen = one(wallets.filter((wallet) => wallet.captureSourceSlug === sourceSlug));
    if (chosen) return chosen;
  }
  // Nothing fits on its own: worth asking only when a wallet not tied to any source or digits could be this one.
  const loose = wallets.some((wallet) => !wallet.captureSourceSlug && !wallet.lastFourDigits && !wallet.marked);
  return { walletId: null, ask: loose };
}
