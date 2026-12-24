/**
 * Names shared by the server, the web admin and the phones for the sources SmartSpend reads bank, wallet and telecom
 * notifications from, and for the subscriptions it recognises in card charges. The data lives in the
 * `capture_sources` and `subscription_catalog` tables (`db/schema.ts`), seeded from `api/lib/capture/` and edited
 * by admins.
 */

export const CAPTURE_SOURCE_KINDS = ["bank", "wallet", "payment_network", "fintech", "telecom", "sms_app"] as const;
export type CaptureSourceKind = (typeof CAPTURE_SOURCE_KINDS)[number];

export const CAPTURE_SOURCE_KIND_LABELS: Record<CaptureSourceKind, string> = {
  bank: "بنك",
  wallet: "محفظة موبايل",
  payment_network: "شبكة دفع",
  fintech: "تطبيق مالي وتقسيط",
  telecom: "شركة اتصالات",
  sms_app: "تطبيق رسايل",
};

/**
 * What a catalog entry is: a subscription service, an app store (never offered, only recognised), or a company a
 * commitment is paid to (decision 0066): a phone or internet line, an installment company, a club or gym, an insurer.
 */
export const SUBSCRIPTION_KINDS = ["service", "store", "telecom", "installment", "club", "insurance"] as const;
/** The kinds a person picks a company from in the commitment form, each for its type. */
export const PROVIDER_KINDS = ["telecom", "installment", "club", "insurance"] as const;
export type SubscriptionKind = (typeof SUBSCRIPTION_KINDS)[number];

export const SUBSCRIPTION_CYCLES = ["weekly", "monthly", "quarterly", "yearly", "varies"] as const;
export type SubscriptionCycle = (typeof SUBSCRIPTION_CYCLES)[number];

export const SUBSCRIPTION_CYCLE_LABELS: Record<SubscriptionCycle, string> = {
  weekly: "كل أسبوع",
  monthly: "كل شهر",
  quarterly: "كل 3 شهور",
  yearly: "كل سنة",
  varies: "مش ثابت",
};

export const CATALOG_STATUSES = ["active", "disabled"] as const;
export type CatalogStatus = (typeof CATALOG_STATUSES)[number];

/** A source as the phones receive it: only what deciding "read this notification?" needs. */
export interface CaptureSourceForPhone {
  slug: string;
  kind: CaptureSourceKind;
  nameAr: string;
  nameEn: string;
  androidPackages: string[];
  senderIds: string[];
  /** Every name it sends messages under; none for a messaging app. */
  senderNames: string[];
}
/**
 * A wallet's balance type: money of the person's own (cash and mobile wallets, a bank account, a debit or a prepaid
 * card) or a credit card's debt. Only the person's own money counts in what they have (decision 0069).
 */
export const CAPTURE_WALLET_KINDS = ["cash", "bank", "debit", "prepaid", "credit", "unknown"] as const;
/** Kinds whose balance a bank message may set: the money is the person's own. */
export const OWN_MONEY_KINDS: readonly CaptureWalletKind[] = ["cash", "bank", "debit", "prepaid"];
export type CaptureWalletKind = typeof CAPTURE_WALLET_KINDS[number];

/** One ready-made iPhone shortcut (decision 0061): its trigger's word, its iCloud link, and who needs it. */
export interface IosShortcut {
  /** The word the automation's trigger looks for, as the bank writes it. */
  word: string;
  /** The iCloud link (https://www.icloud.com/shortcuts/…), or null while it is not published. */
  url: string | null;
  /** Raised when the shortcut is rebuilt: a phone whose runs report an older one is offered the new link. */
  version: number;
  /** Most people need it ("Most common"). */
  common: boolean;
  /** Banks and wallets (catalog slugs) whose messages carry this word; it is suggested to people who get theirs. */
  sources: string[];
}

/** The words Egyptian banks and wallets write next to an amount, most used first; used until the admin saves a list. */
export const DEFAULT_IOS_SHORTCUTS: IosShortcut[] = [
  // Built on iOS 27 with the store build; each passes the message, its sender, its word and its version (5).
  { word: "جم", url: "https://www.icloud.com/shortcuts/ec17554303054159a76e19ce15a9c89c", version: 5, common: true, sources: [] },
  { word: "EGP", url: "https://www.icloud.com/shortcuts/3e730c54d6cc47b5a1b847d525231bf9", version: 5, common: true, sources: [] },
  { word: "جنيه", url: "https://www.icloud.com/shortcuts/74bb208968a74dbe8ac2c645ba181518", version: 5, common: false, sources: [] },
  { word: "ج.م", url: "https://www.icloud.com/shortcuts/ccf1389526394c49b051ff00e42c1a66", version: 5, common: false, sources: [] },
];

/** The only addresses a shortcut link may have. */
export const ICLOUD_SHORTCUT_LINK = /^https:\/\/www\.icloud\.com\/shortcuts\/[A-Za-z0-9]{16,64}\/?$/;
