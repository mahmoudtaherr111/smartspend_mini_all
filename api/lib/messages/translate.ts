/**
 * The server's own words in the app's language (docs/decisions/0088-the-interface-language-is-the-whole-language.md).
 * Code writes a message in Arabic where it happens; here, at the edge, it becomes English for an app in English:
 * `english.ts` is keyed by the Arabic, `{}` standing for a value. A value is translated only when it is one of ours
 * too (a category, a month, an amount's unit): a name, a shop or anything a person wrote stays as they wrote it.
 * A text with no English is sent in Arabic, whole, never half and half.
 */
import type { AppLanguage } from "../../../contracts/app-language";
import type { AgentBlock } from "../../../contracts/agent-blocks";
import { englishCategoryNames } from "../../../contracts/category-names";
import { FX_TITLES, MARKET_BANKS } from "../../../contracts/market";
import { SITE_GUIDE_ENGLISH } from "../../services/site-guide/english";
import { SITE_GUIDE_CHUNKS } from "../../services/site-guide/knowledge-base";
import { parseArabicNumbers } from "../arabic-number-parser";
import { ENGLISH } from "./english";

const ARABIC = /[\u0600-\u06FF]/;

const MONTHS: Record<string, string> = {
  يناير: "January", فبراير: "February", مارس: "March", أبريل: "April", ابريل: "April", مايو: "May", يونيو: "June",
  يوليو: "July", أغسطس: "August", سبتمبر: "September", أكتوبر: "October", نوفمبر: "November", ديسمبر: "December",
};
const WEEKDAYS: Record<string, string> = {
  الأحد: "Sunday", الحد: "Sunday", الاتنين: "Monday", الإثنين: "Monday", الاثنين: "Monday", التلات: "Tuesday", الثلاثاء: "Tuesday",
  الأربع: "Wednesday", الأربعاء: "Wednesday", الخميس: "Thursday", الجمعة: "Friday", السبت: "Saturday",
};
/** Counts the way messages write them: «3 عمليات», «تلات عمليات», «عمليتين». */
const COUNTED: Array<{ one: string[]; two: string; many: string[]; english: [string, string] }> = [
  { one: ["عملية واحدة", "عملية"], two: "عمليتين", many: ["عمليات", "عملية"], english: ["transaction", "transactions"] },
  { one: ["يوم واحد"], two: "يومين", many: ["أيام", "ايام", "يوم"], english: ["day", "days"] },
  { one: ["شهر واحد"], two: "شهرين", many: ["شهور", "شهر"], english: ["month", "months"] },
  { one: ["دقيقة واحدة"], two: "دقيقتين", many: ["دقايق", "دقيقة"], english: ["minute", "minutes"] },
  { one: ["رسالة واحدة"], two: "رسالتين", many: ["رسايل", "رسالة"], english: ["message", "messages"] },
];

interface Template {
  pattern: RegExp;
  english: string;
}

/** Everything read once, on the first English message. */
let ready: { exact: Map<string, string>; templates: Template[]; names: Map<string, string> } | null = null;

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function catalog() {
  if (ready) return ready;
  const exact = new Map<string, string>();
  const templates: Array<Template & { fixed: number }> = [];
  for (const [arabic, english] of Object.entries(ENGLISH)) {
    if (!arabic.includes("{}")) {
      exact.set(arabic, english);
      continue;
    }
    const parts = arabic.split("{}");
    templates.push({
      pattern: new RegExp(`^${parts.map(escaped).join("([\\s\\S]*?)")}$`),
      english,
      fixed: parts.join("").length,
    });
  }
  for (const chunk of SITE_GUIDE_CHUNKS) {
    const english = SITE_GUIDE_ENGLISH[chunk.id];
    if (!english) continue;
    exact.set(chunk.title, english.title);
    chunk.steps.forEach((step, index) => {
      if (english.steps[index]) exact.set(step, english.steps[index]);
    });
  }
  // The template with the most words of its own says the most about what the text is.
  templates.sort((a, b) => b.fixed - a.fixed);

  const names = new Map<string, string>();
  const { categories, subCategories } = englishCategoryNames();
  for (const [arabic, english] of categories) names.set(arabic, english);
  for (const list of subCategories.values()) for (const [arabic, english] of list) if (!names.has(arabic)) names.set(arabic, english);
  for (const [asset, arabic] of Object.entries(FX_TITLES)) names.set(arabic, FX_ENGLISH[asset] ?? asset.toUpperCase());
  for (const bank of MARKET_BANKS) names.set(bank.ar, bank.en);
  ready = { exact, templates, names };
  return ready;
}

const FX_ENGLISH: Record<string, string> = {
  usd: "US dollar", eur: "Euro", sar: "Saudi riyal", gbp: "British pound", aed: "UAE dirham", kwd: "Kuwaiti dinar",
};

/** A catalog entry for the whole text, or null. */
function fromCatalog(text: string, depth: number): string | null {
  const { exact, templates } = catalog();
  const found = exact.get(text) ?? exact.get(text.trim());
  if (found !== undefined) return found;
  if (depth > 4) return null;
  for (const { pattern, english } of templates) {
    const match = pattern.exec(text);
    if (!match) continue;
    let next = 0;
    return english.replace(/\{\}/g, () => valueText(match[(next += 1)] ?? "", depth + 1));
  }
  return null;
}

/** «3 عمليات», «تلات عمليات», «يومين» in English; null for anything else. */
function countText(text: string): string | null {
  for (const { one, two, many, english } of COUNTED) {
    if (one.includes(text)) return `1 ${english[0]}`;
    if (text === two) return `2 ${english[1]}`;
    const unit = many.find((word) => text.endsWith(` ${word}`));
    if (!unit) continue;
    const count = parseArabicNumbers(text.slice(0, -unit.length - 1)).trim();
    if (/^\d[\d,.]*$/.test(count)) return `${count} ${english[Number(count) === 1 ? 0 : 1]}`;
  }
  return null;
}

/** A text of only numbers, months, weekdays and the small words between them: «من 1 ديسمبر», «الخميس 3 ديسمبر 2026». */
function dateText(text: string): string | null {
  if (!ARABIC.test(text)) return null;
  const words = text.split(/(\s+|[–،-])/);
  const out = words.map((word) => (ARABIC.test(word) ? (word === "،" ? "," : MONTHS[word] ?? WEEKDAYS[word]) : word));
  return out.some((word) => word === undefined) ? null : out.join("");
}

/** What stood in a `{}`: translated when it is one of ours, else exactly as it was. */
function valueText(value: string, depth = 0): string {
  const text = value.trim();
  if (!text || !ARABIC.test(text)) return value;
  const around = (english: string) => value.replace(text, () => english);
  const name = catalog().names.get(text);
  if (name) return around(name);
  const amount = /^(-?[\d,.]+)\s*(?:جنيه|ج\.م\.?)$/.exec(text);
  if (amount) return around(`EGP ${amount[1]}`);
  const plain = countText(text) ?? dateText(text);
  if (plain) return around(plain);
  // «100 في اليوم»: a figure and one of our units.
  const counted = /^([\d,.]+) (.+)$/.exec(text);
  const unit = counted && catalog().exact.get(counted[2]);
  if (counted && unit) return around(`${counted[1]} ${unit}`);
  const known = fromCatalog(value, depth);
  if (known !== null) return known;
  if (depth > 4) return value;
  for (const [mark, english] of [[" · ", " · "], ["، ", ", "]] as const) {
    if (text.includes(mark)) return around(text.split(mark).map((part) => valueText(part, depth + 1)).join(english));
  }
  return value;
}

/** One of the server's texts in the app's language; anything the catalog does not know comes back as it is. */
export function translateText(text: string, language: AppLanguage): string {
  if (language !== "en" || !ARABIC.test(text)) return text;
  const whole = fromCatalog(text, 0);
  if (whole !== null) return whole;
  // A note put together from several sentences: all of them in English, or none.
  const sentences = text.split(/(?<=[.؟!])\s+/);
  if (sentences.length < 2) return text;
  const english = sentences.map((sentence) => (ARABIC.test(sentence) ? fromCatalog(sentence, 0) : sentence));
  return english.every((sentence) => sentence !== null) ? english.join(" ") : text;
}

/** A label the app wrote: a category, a period, a count, or a text of the catalog. */
export function translateLabel(text: string, language: AppLanguage): string {
  return language === "en" ? valueText(text) : text;
}

/** A procedure's answer whose `message` is a sentence for the user, in the app's language. */
export function translateMessage<T>(data: T, language: AppLanguage): T {
  if (language !== "en" || !data || typeof data !== "object" || Array.isArray(data)) return data;
  const message = (data as { message?: unknown }).message;
  if (typeof message !== "string") return data;
  return { ...data, message: translateText(message, language) };
}

/** A stored or new notification, in the app's language. */
export function translateNotice<T extends { title: string; body: string }>(notice: T, language: AppLanguage): T {
  if (language !== "en") return notice;
  return { ...notice, title: translateText(notice.title, language), body: translateText(notice.body, language) };
}

/** A card of the assistant: its own titles, labels and notes; never the words a person gave an entry. */
export function translateBlock<T extends AgentBlock>(block: T, language: AppLanguage): T {
  if (language !== "en") return block;
  const label = (text: string) => translateLabel(text, language);
  const optional = (text: string | undefined) => (text === undefined ? undefined : label(text));
  const translated = ((): AgentBlock => {
    const card: AgentBlock = block;
    switch (card.kind) {
      case "fact":
        return {
          ...card,
          title: label(card.title),
          ...(card.period !== undefined ? { period: label(card.period) } : {}),
          items: card.items.map((item) => ({ ...item, label: label(item.label), ...(item.unit ? { unit: label(item.unit) } : {}) })),
          ...(card.coverage !== undefined ? { coverage: translateText(card.coverage, language) } : {}),
        };
      case "draft":
        return {
          ...card,
          title: label(card.title),
          items: card.items.map((item) => ({ ...item, label: fromCatalog(item.label, 0) ?? item.label, ...(item.detail ? { detail: label(item.detail) } : {}) })),
          ...(card.message !== undefined ? { message: translateText(card.message, language) } : {}),
        };
      case "guide":
        return { ...card, title: translateText(card.title, language), steps: card.steps.map((step) => translateText(step, language)) };
      case "price":
        return { ...card, title: label(card.title), unit: label(card.unit) };
      case "receipt":
        return { ...card, title: label(card.title), items: card.items.map((item) => ({ ...item, ...(item.category ? { category: optional(item.category) } : {}) })) };
      case "table":
        return { ...card, title: label(card.title), columns: card.columns.map(label), ...(card.period ? { period: optional(card.period) } : {}) };
      case "chart":
        return { ...card, title: label(card.title), points: card.points.map((point) => ({ ...point, label: label(point.label) })), ...(card.period ? { period: optional(card.period) } : {}) };
      case "quick_replies":
        return { ...card, replies: card.replies.map((reply) => translateText(reply, language)) };
      default:
        return card;
    }
  })();
  return translated as T;
}
