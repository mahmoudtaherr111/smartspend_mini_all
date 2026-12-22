/**
 * Which four questions the opening shows, which one a message is, and which were already used today.
 */
import { STARTERS_SHOWN, type ChatStarter } from "../../../../contracts/chat-starters";
import type { AppLanguage } from "../../../../contracts/app-language";
import { businessDateKey } from "../../../lib/app-time";
import { createLogger } from "../../../lib/log";
import { stateGet, stateSet } from "../../../lib/redis-client";
import { writtenNumbers } from "../guard";
import { answersWhenAsked, budgetText, cutText, saveText, STARTERS, type Starter, type StarterId, type StarterKind } from "./catalog";
import type { StarterContext, StarterUser } from "./context";
import { wayOf } from "./ways";
import { CUTTABLE } from "./words";

const log = createLogger("agent");

/** Two that ask for the same thing about the same category: one of them is enough. */
const SAME_GROUND: StarterId[][] = [["cut_category", "category_budget"]];

const overlaps = (chosen: Starter[], next: Starter) =>
  SAME_GROUND.some((pair) => pair.includes(next.id) && chosen.some((item) => pair.includes(item.id)));

export function pickStarters(ctx: StarterContext, lang: AppLanguage, { usedToday }: { usedToday: string[] }): ChatStarter[] {
  // Best first; a question used today goes behind every one that was not.
  const rank = (item: Starter) => item.score(ctx) - (usedToday.includes(item.id) ? 1000 : 0);
  const eligible = STARTERS.filter((item) => item.eligible(ctx)).sort((a, b) => rank(b) - rank(a));
  const chosen: Starter[] = [];
  const shown = (kind: StarterKind) => chosen.filter((item) => item.kind === kind).length;
  const take = (fits: (item: Starter) => boolean) => {
    const next = eligible.find((item) => !chosen.includes(item) && !overlaps(chosen, item) && fits(item));
    if (next) chosen.push(next);
    return Boolean(next);
  };
  for (const kind of ["status", "insight", "plan"] as const) take((item) => item.kind === kind);
  take((item) => item.kind !== "basics" && shown(item.kind) < 2);
  while (chosen.length < STARTERS_SHOWN && take((item) => item.kind === "basics"));
  return chosen.slice(0, STARTERS_SHOWN).map((item) => {
    const text = item.text(ctx, lang);
    return { id: item.id, label: text, prompt: text, icon: item.icon };
  });
}

/** A sentence's letters and digits alone, so spacing, punctuation, hamza and tashkeel do not tell two apart. */
export function lettersOf(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ؤ/g, "و")
    .replace(/[ئى]/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[^\p{L}\p{N}]|ء/gu, "");
}

export interface StarterMatch {
  id: StarterId;
  lang: AppLanguage;
  /** The sum the message names: the monthly saving of `save_amount`, the salary of `split_salary`. */
  amount?: number;
  /** The category the message names, for `cut_category` and `category_budget`. */
  category?: string;
}

const LANGUAGES = ["ar", "en"] as const;
const SAVING_RANGE = [100, 50_000] as const;

const withoutDigits = (text: string) => lettersOf(text).replace(/\d/g, "");

export function matchStarter(message: string, ctx: StarterContext): StarterMatch | null {
  const letters = lettersOf(message);
  if (!letters) return null;
  // Any category with enough entries to speak about, not only the biggest one.
  if (ctx.picture) {
    for (const category of Object.keys(CUTTABLE)) {
      if (ctx.entries.filter((entry) => entry.category === category).length < 3) continue;
      for (const lang of LANGUAGES) {
        if (lettersOf(cutText(category, lang)) === letters) return { id: "cut_category", lang, category };
        if (!ctx.budgetCategories.includes(category) && lettersOf(budgetText(category, lang)) === letters) {
          return { id: "category_budget", lang, category };
        }
      }
    }
  }
  for (const item of STARTERS) {
    if (item.id === "cut_category" || item.id === "category_budget" || !item.eligible(ctx)) continue;
    for (const lang of LANGUAGES) {
      // The figure is worked out from the pace, which moves between showing and tapping, and people edit it.
      if (item.id === "save_amount") {
        const numbers = writtenNumbers(message);
        const amount = numbers.length === 1 ? numbers[0].value : 0;
        if (amount >= SAVING_RANGE[0] && amount <= SAVING_RANGE[1] && withoutDigits(saveText(amount, lang)) === withoutDigits(message)) {
          return { id: item.id, lang, amount };
        }
      } else if (lettersOf(item.text(ctx, lang)) === letters) return { id: item.id, lang };
    }
  }
  return wordedOtherwise(message, ctx);
}

/** The same question in the person's own words (`ways.ts`), where this account has what the answer needs. */
function wordedOtherwise(message: string, ctx: StarterContext): StarterMatch | null {
  const way = wayOf(message);
  if (!way) return null;
  const { amount, category } = way;
  const lang: AppLanguage = /[\u0600-\u06FF]/.test(message) ? "ar" : "en";
  if (category) {
    const enough = ctx.picture && ctx.entries.filter((entry) => entry.category === category).length >= 3;
    return enough ? { id: "cut_category", lang, category } : null;
  }
  if (way.ids[0] === "split_salary" && amount !== undefined) return amount >= 1000 ? { id: "split_salary", lang, amount } : null;
  if (amount !== undefined && (amount < SAVING_RANGE[0] || amount > SAVING_RANGE[1])) return null;
  const id = way.ids.find((item) => answersWhenAsked(item, ctx));
  return id ? { id, lang, ...(amount !== undefined ? { amount } : {}) } : null;
}

const DAY_SECONDS = 24 * 60 * 60;
const usedKey = (user: StarterUser) => `chat:starters:used:${user.userType}:${user.userId}:${businessDateKey()}`;

export async function startersUsedToday(user: StarterUser): Promise<string[]> {
  try {
    const stored: unknown = JSON.parse((await stateGet(usedKey(user))) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch (error) {
    log.warn({ err: error, event: "agent.starters_used_read_failed" }, "Today's used suggestions could not be read");
    return [];
  }
}

export async function markStarterUsed(user: StarterUser, id: string): Promise<void> {
  try {
    const used = await startersUsedToday(user);
    if (!used.includes(id)) await stateSet(usedKey(user), DAY_SECONDS, JSON.stringify([...used, id]));
  } catch (error) {
    log.warn({ err: error, event: "agent.starters_used_write_failed" }, "A used suggestion could not be kept");
  }
}
