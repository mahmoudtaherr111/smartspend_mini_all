/**
 * What the market data service knows about, shared by the server (`api/services/market`), the admin console's market
 * page and the registry's defaults: the kinds of lookup, the assets and banks it names, the sane bounds of each value,
 * and the shape of the certificates table an admin maintains. Decision 0072.
 */

export const MARKET_KINDS = ["gold", "fx", "certificates", "egx"] as const;
export type MarketKind = (typeof MARKET_KINDS)[number];

/** The kinds an admin can switch on and off: the four above and the in-domain search. */
export const MARKET_SWITCHES = [...MARKET_KINDS, "search"] as const;
export type MarketSwitch = (typeof MARKET_SWITCHES)[number];

export const MARKET_KIND_LABELS: Record<MarketSwitch, string> = {
  gold: "الدهب",
  fx: "العملات",
  certificates: "الشهادات والودائع",
  egx: "البورصة",
  search: "البحث في المجال المالي",
};

/** What each kind may be kept, in minutes, before it is looked up again. */
export const MARKET_DEFAULT_TTL_MINUTES: Record<MarketSwitch, number> = {
  gold: 20,
  fx: 60,
  certificates: 1_440,
  egx: 15,
  search: 60,
};

export const GOLD_ASSETS = ["gold_24k", "gold_21k", "gold_18k", "gold_pound", "ounce"] as const;
export type GoldAsset = (typeof GOLD_ASSETS)[number];

/** Grams of fine gold in a troy ounce. */
export const GRAMS_PER_OUNCE = 31.1035;
/** Purity of each karat: 24 karat is pure gold. */
export const KARAT_PURITY: Record<24 | 21 | 18, number> = { 24: 1, 21: 21 / 24, 18: 18 / 24 };
/** The Egyptian gold pound is eight grams of 21 karat gold. */
export const GOLD_POUND_GRAMS_21K = 8;

export const FX_ASSETS = ["usd", "eur", "sar", "gbp", "aed", "kwd"] as const;
export type FxAsset = (typeof FX_ASSETS)[number];

export const FX_TITLES: Record<FxAsset, string> = {
  usd: "الدولار الأمريكي",
  eur: "اليورو",
  sar: "الريال السعودي",
  gbp: "الجنيه الإسترليني",
  aed: "الدرهم الإماراتي",
  kwd: "الدينار الكويتي",
};

export interface MarketBank {
  id: string;
  ar: string;
  en: string;
  /** The bank's own site: where a row without its own page points. */
  site: string;
  /** Lowercase, without diacritics; matched against what was said. */
  aliases: string[];
}

export const MARKET_BANKS: readonly MarketBank[] = [
  { id: "nbe", ar: "البنك الأهلي المصري", en: "National Bank of Egypt", site: "https://www.nbe.com.eg", aliases: ["nbe", "national bank of egypt", "الاهلي", "البنك الاهلي", "الاهلي المصري", "البنك الاهلي المصري"] },
  { id: "misr", ar: "بنك مصر", en: "Banque Misr", site: "https://www.banquemisr.com", aliases: ["misr", "banque misr", "bm", "مصر", "بنك مصر"] },
  { id: "cib", ar: "البنك التجاري الدولي", en: "CIB", site: "https://www.cibeg.com", aliases: ["cib", "commercial international bank", "التجاري الدولي", "البنك التجاري الدولي", "سي اي بي"] },
  { id: "bdc", ar: "بنك القاهرة", en: "Banque du Caire", site: "https://www.bdc.com.eg", aliases: ["bdc", "banque du caire", "بنك القاهرة", "القاهرة"] },
  { id: "qnb", ar: "بنك قطر الوطني", en: "QNB", site: "https://www.qnbalahli.com", aliases: ["qnb", "qnb alahli", "قطر الوطني", "بنك قطر الوطني", "كيو ان بي"] },
  { id: "alexbank", ar: "بنك الإسكندرية", en: "AlexBank", site: "https://www.alexbank.com", aliases: ["alexbank", "alex bank", "بنك الاسكندرية", "الاسكندرية"] },
  { id: "aaib", ar: "البنك العربي الأفريقي", en: "Arab African International Bank", site: "https://www.aaib.com", aliases: ["aaib", "arab african", "البنك العربي الافريقي", "العربي الافريقي"] },
  { id: "hsbc", ar: "إتش إس بي سي مصر", en: "HSBC Egypt", site: "https://www.hsbc.com.eg", aliases: ["hsbc", "اتش اس بي سي", "اتش اس بي سي مصر"] },
  { id: "faisal", ar: "بنك فيصل الإسلامي", en: "Faisal Islamic Bank", site: "https://www.faisalbank.com.eg", aliases: ["faisal", "faisal islamic", "بنك فيصل", "فيصل الاسلامي", "بنك فيصل الاسلامي"] },
];

/** Spelling-proof form of a name said aloud: lowercase, no diacritics, one alef, one ya, ta marbuta as ha, one space. */
export function foldMarketText(value: string): string {
  return String(value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit)))
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The bank a name said aloud means, or null when it names none of the banks the service knows. */
export function marketBankFor(name: string | undefined): MarketBank | null {
  const folded = foldMarketText(name ?? "");
  if (!folded) return null;
  return MARKET_BANKS.find((bank) => bank.id === folded || bank.aliases.some((alias) => foldMarketText(alias) === folded)) ?? null;
}

export interface MarketBounds {
  min: number;
  max: number;
}

/**
 * The believable range of each value, in Egyptian pounds unless the key says otherwise: a number outside it is
 * not published, it is a misreading. The admin can widen them (`market_bounds`) when the market really moves out.
 */
export const MARKET_DEFAULT_BOUNDS: Record<string, [number, number]> = {
  gold_24k: [1_000, 40_000],
  gold_21k: [800, 35_000],
  gold_18k: [700, 30_000],
  ounce_usd: [500, 20_000],
  usd: [20, 200],
  eur: [20, 250],
  sar: [5, 60],
  gbp: [25, 300],
  aed: [5, 60],
  kwd: [60, 800],
  egx_index: [500, 1_000_000],
  egx_equity: [0.01, 100_000],
  certificate_rate_pct: [0.5, 60],
};

/** Egyptian finance sites the search may rely on: a source from any other site is not accepted. */
export const MARKET_DEFAULT_DOMAINS: readonly string[] = [
  "cbe.org.eg",
  "egx.com.eg",
  "fra.gov.eg",
  "mof.gov.eg",
  "capmas.gov.eg",
  "nbe.com.eg",
  "banquemisr.com",
  "cibeg.com",
  "bdc.com.eg",
  "qnbalahli.com",
  "mubasher.info",
  "enterprise.press",
  "arabfinance.com",
  "zawya.com",
  "isagha.com",
  "ahram.org.eg",
  "amwalalghad.com",
  "alborsaanews.com",
];

/** What the in-domain search answers about; a question with none of these words is out of domain. */
export const MARKET_DEFAULT_TOPICS: readonly string[] = [
  "دهب", "ذهب", "جنيه دهب", "عيار", "سبيكة", "اونصة", "gold",
  "دولار", "يورو", "ريال", "درهم", "دينار", "استرليني", "عملة", "عملات", "سعر الصرف", "صرف", "dollar", "euro", "exchange rate",
  "شهادة", "شهادات", "وديعة", "ودائع", "فايدة", "فوايد", "عائد", "عوائد", "دفتر توفير", "حساب توفير", "certificate", "deposit", "interest rate",
  "بورصة", "البورصة", "مؤشر", "سهم", "اسهم", "صندوق", "صناديق", "وثيقة", "egx", "stock", "index", "fund",
  "البنك المركزي", "مركزي", "الفايدة", "ريبو", "كوريدور", "تضخم", "inflation", "central bank",
  "اذون خزانة", "اذن خزانة", "سندات", "سند", "treasury", "bond",
  "بنك", "البنك الاهلي", "بنك مصر", "cib", "nbe", "qnb",
  "الرقابة المالية", "الضريبة", "ضريبة", "ضرايب",
];

/** One certificate or deposit an admin keeps in the table. */
export const CERTIFICATE_PAYOUTS = ["monthly", "quarterly", "semiannual", "annual", "maturity"] as const;
export type CertificatePayout = (typeof CERTIFICATE_PAYOUTS)[number];
export const CERTIFICATE_PAYOUT_LABELS: Record<CertificatePayout, string> = {
  monthly: "عائد شهري",
  quarterly: "عائد كل 3 شهور",
  semiannual: "عائد كل 6 شهور",
  annual: "عائد سنوي",
  maturity: "عائد في الآخر",
};

export interface CertificateRow {
  /** A bank id from `MARKET_BANKS`. */
  bank: string;
  /** What the bank calls the product, as the page shows it. */
  product: string;
  kind: "certificate" | "deposit";
  termMonths: number;
  /** The yearly return in percent. */
  ratePct: number;
  payout: CertificatePayout;
  minAmount?: number;
  /** The bank's own page for this product. */
  sourceUrl?: string;
}

export interface CertificatesTable {
  /** The Cairo date (`YYYY-MM-DD`) the admin last checked every row against the banks. Empty when never. */
  updatedAt: string;
  rows: CertificateRow[];
}

export const EMPTY_CERTIFICATES_TABLE: CertificatesTable = { updatedAt: "", rows: [] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function httpUrl(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The table an admin saved, read defensively: a malformed setting is an empty table, a malformed row is dropped, and
 * a row's numbers must be finite and inside the bounds, so a typo never becomes a fact the call speaks.
 */
export function parseCertificatesTable(raw: string | undefined, bounds: MarketBounds = { min: MARKET_DEFAULT_BOUNDS.certificate_rate_pct[0], max: MARKET_DEFAULT_BOUNDS.certificate_rate_pct[1] }): CertificatesTable {
  if (!raw?.trim()) return { ...EMPTY_CERTIFICATES_TABLE, rows: [] };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ...EMPTY_CERTIFICATES_TABLE, rows: [] };
  }
  if (!isRecord(value)) return { ...EMPTY_CERTIFICATES_TABLE, rows: [] };
  const updatedAt = typeof value.updatedAt === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.updatedAt) ? value.updatedAt : "";
  const rows: CertificateRow[] = [];
  for (const item of Array.isArray(value.rows) ? value.rows : []) {
    if (!isRecord(item)) continue;
    const bank = typeof item.bank === "string" ? marketBankFor(item.bank)?.id : undefined;
    const product = typeof item.product === "string" ? item.product.trim().slice(0, 80) : "";
    const termMonths = Number(item.termMonths);
    const ratePct = Number(item.ratePct);
    const payout = CERTIFICATE_PAYOUTS.find((candidate) => candidate === item.payout);
    if (!bank || !product || !payout) continue;
    if (!Number.isInteger(termMonths) || termMonths < 1 || termMonths > 600) continue;
    if (!Number.isFinite(ratePct) || ratePct < bounds.min || ratePct > bounds.max) continue;
    const minAmount = Number(item.minAmount);
    const sourceUrl = httpUrl(item.sourceUrl);
    rows.push({
      bank,
      product,
      kind: item.kind === "deposit" ? "deposit" : "certificate",
      termMonths,
      ratePct,
      payout,
      ...(Number.isFinite(minAmount) && minAmount > 0 ? { minAmount } : {}),
      ...(sourceUrl ? { sourceUrl } : {}),
    });
  }
  return { updatedAt, rows };
}

export function serializeCertificatesTable(table: CertificatesTable): string {
  return JSON.stringify({ updatedAt: table.updatedAt, rows: table.rows });
}

/** A list setting written as lines or commas, as the admin types it: trimmed, de-duplicated, empty ones dropped. */
export function parseMarketList(raw: string | undefined): string[] {
  return [...new Set(String(raw ?? "").split(/[\n,;،؛]+/).map((entry) => entry.trim()).filter(Boolean))];
}

/** The bounds setting over the built-in ones: a key the admin left out keeps its default; a malformed pair is ignored. */
export function parseMarketBounds(raw: string | undefined): Record<string, MarketBounds> {
  const out: Record<string, MarketBounds> = {};
  for (const [key, [min, max]] of Object.entries(MARKET_DEFAULT_BOUNDS)) out[key] = { min, max };
  if (!raw?.trim()) return out;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return out;
  }
  if (!isRecord(value)) return out;
  for (const [key, pair] of Object.entries(value)) {
    if (!Array.isArray(pair) || pair.length !== 2) continue;
    const [min, max] = [Number(pair[0]), Number(pair[1])];
    if (Number.isFinite(min) && Number.isFinite(max) && min >= 0 && max > min) out[key] = { min, max };
  }
  return out;
}
