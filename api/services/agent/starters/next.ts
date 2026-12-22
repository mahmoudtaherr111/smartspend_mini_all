/**
 * The questions offered as chips under an answer: a yes to what it offered, then at most two suggestions near what was
 * just answered, none of them offered before in the conversation. They follow the answer and never nag: under an answer
 * that read nothing there are none. Each chip is a starter's own words, so tapping it is answered by code.
 */
import type { AgentBlock } from "../../../../contracts/agent-blocks";
import type { AppLanguage } from "../../../../contracts/app-language";
import { starterById, type StarterId } from "./catalog";
import type { StarterContext } from "./context";
import { lettersOf, matchStarter, pickStarters } from "./pick";

export interface NextInput {
  ctx: StarterContext;
  lang: AppLanguage;
  /** The starter just answered, or null for a typed question. */
  starterId?: string | null;
  /** Every message the person sent in this conversation, the one just answered last. */
  asked: string[];
  /** The chips already shown in this conversation. */
  offered: string[];
  text: string;
  blocks: AgentBlock[];
  /** Tool names, with the metric where known ("money_query:compare"). */
  toolsUsed: string[];
  /** The turn failed or answered with the fallback. */
  failed?: boolean;
}

const RELATED: Record<StarterId, StarterId[]> = {
  till_payday: ["per_day", "cut_category", "due_soon", "where_money"],
  month_check: ["repeated_charge", "where_money", "till_payday", "compare", "per_day"],
  per_day: ["till_payday", "cut_category", "due_soon", "where_money"],
  due_soon: ["till_payday", "per_day", "subscriptions"],
  where_money: ["cut_category", "compare", "save_amount", "subscriptions"],
  cut_category: ["category_budget", "save_amount", "where_money", "per_day"],
  repeated_charge: ["subscriptions", "month_check", "where_money"],
  compare: ["where_money", "cut_category", "till_payday"],
  subscriptions: ["repeated_charge", "where_money", "due_soon", "save_amount"],
  goal_pace: ["save_amount", "where_money", "cut_category"],
  split_salary: ["due_soon", "category_budget", "per_day", "goal_pace"],
  save_amount: ["cut_category", "category_budget", "goal_pace", "where_money"],
  category_budget: ["where_money", "save_amount", "per_day"],
  what_can_you_do: ["where_money", "month_check", "how_to_record", "start_saving", "gold_dollar"],
  how_to_record: ["bank_messages", "start_saving", "what_can_you_do"],
  start_saving: ["goal_pace", "save_amount", "how_to_record", "what_can_you_do"],
  gold_dollar: ["month_check", "goal_pace", "where_money", "what_can_you_do"],
  bank_messages: ["how_to_record", "what_can_you_do", "where_money"],
};

const EXPLORED: StarterId[] = ["where_money", "cut_category", "compare"];

/** What is near a typed question, placed by what was read for it: the metric, or the title of the card it showed. */
function relatedToRead(toolsUsed: string[], blocks: AgentBlock[]): { answered: StarterId | null; ids: StarterId[] } {
  const titles = blocks.map((block) => ("title" in block ? block.title : "")).join(" ");
  const read = `${toolsUsed.join(" ")} ${titles}`;
  const as = (answered: StarterId) => ({ answered, ids: RELATED[answered] });
  if (/explore_entries/.test(read)) return { answered: null, ids: EXPLORED };
  if (/compare|مقارنة/.test(read)) return as("compare");
  if (/breakdown|drivers|موزّع/.test(read)) return as("where_money");
  if (/goals|الأهداف/.test(read)) return as("goal_pace");
  if (/picture|وضعك/.test(read)) return as("month_check");
  if (/commitments|التزام/.test(read)) return as("due_soon");
  if (/balance|أرصدة/.test(read)) return as("till_payday");
  if (/budgets|ميزاني/.test(read)) return as("per_day");
  if (/\bmarket\b/.test(read)) return as("gold_dollar");
  if (/app_help/.test(read)) return as("bank_messages");
  // One figure from the ledger is not a look at the month.
  if (/money_query/.test(read)) return { answered: null, ids: ["where_money", "compare", "till_payday"] };
  return { answered: null, ids: [] };
}

const OFFER = /(?:^|\s)تحب(?:ي)?\s+(?:أ|ا|ن)\S|(?:^|\s)أ(?:عمل|ظبط|حذف|مسح|سجل|حط)(?:ها|ه)?(?:لك|ك)(?:\s|[؟?]|$)|want me to|shall i|should i|would you like me to|do you want me to/i;
const GREETING = /^(?:(?:ازيك|ازيكم|ازي الحال|صباح الخير|صباح النور|صباح الفل|مساء الخير|مساء النور|مساء الفل|السلام عليكم|سلام عليكم|عامل ايه|عامله ايه|اخبارك ايه|اخبارك|ايه الاخبار|اهلا|مرحبا|هاي|hi|hello|hey|good morning|good evening|how are you|how is it going)(?: |$))+(?:(?:يا \S+|there|لوجي|حازم|loji|hazem)(?: |$))*$/;

/** A hello and nothing else: the chips answer «what is on your mind?», even under an answer that asks something. */
export function isGreeting(message: string): boolean {
  const words = message
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
  return words.split(" ").length <= 5 && GREETING.test(words);
}

const EITHER = /\sولا\s|\bor\b/i;
const NEEDS_WORDS = /(?:^|\s)و?(?:بكام|كام|امتى|إمتى|إيه|ايه|فين|مين|أنهي|انهي|قولي|قوللي|اكتب)(?:\s|[؟?،]|$)|how much|how many|\bwhen\b|\bwhat\b|\bwhich\b|\bwhere\b|tell me/i;

function lastSentence(text: string): string {
  const sentences = text.trim().split(/(?<=[.!?؟])\s+|\n+/).filter(Boolean);
  return sentences.at(-1) ?? "";
}

/** A saving's figure moves with the pace: the same question with another number is still that question. */
const sameAs = (text: string) => lettersOf(text).replace(/\d/g, "");

export function nextQuestions(input: NextInput): string[] {
  const { ctx, lang, starterId, asked, offered, text, blocks, toolsUsed, failed } = input;
  // A budget's draft card has its own buttons.
  if (failed || starterId === "category_budget") return [];
  if (blocks.some((block) => block.kind === "draft" && block.status === "pending")) return [];
  if (blocks.length && blocks.every((block) => block.kind === "receipt")) return [];

  const message = asked.at(-1) ?? "";
  const greeting = isGreeting(message);
  const last = greeting ? "" : lastSentence(text);
  const question = /[؟?]["»)\s]*$/.test(last);
  const offer = question && OFFER.test(last) && !EITHER.test(last);
  if (question && !offer && (EITHER.test(last) || NEEDS_WORDS.test(last))) return [];

  const chips = offer ? [lang === "en" ? "Yes, go ahead" : "آه، يلا"] : [];
  const seen = new Set([...asked, ...offered].map(sameAs));
  let answered = (starterId as StarterId | null | undefined) ?? matchStarter(message, ctx)?.id ?? null;
  let ids: StarterId[];
  if (greeting) ids = pickStarters(ctx, lang, { usedToday: [] }).map((item) => item.id as StarterId);
  else if (answered) ids = RELATED[answered] ?? [];
  else ({ answered, ids } = relatedToRead(toolsUsed, blocks));

  let suggested = 0;
  for (const id of ids) {
    const item = starterById(id);
    if (suggested >= 2) break;
    if (!item || id === answered || !item.eligible(ctx)) continue;
    if (seen.has(sameAs(item.text(ctx, "ar"))) || seen.has(sameAs(item.text(ctx, "en")))) continue;
    chips.push(item.text(ctx, lang));
    suggested += 1;
  }
  return chips;
}
