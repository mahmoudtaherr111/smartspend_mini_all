/**
 * How far Google's Decisions API (`gemini-decision-2`) gets on our labelled sentences.
 *
 *   npx tsx api/qa/understanding/decision-probe.ts --set api/qa/understanding/locked-set.json [--rpm 20] [--limit N]
 *     [--model gemini-decision-2] [--out <dir>]
 *
 * The Decisions API only picks among labels we give it (yes/no, one of N options, a rubric level), with calibrated
 * probabilities and no generated text. It cannot split a sentence into events or read an amount, a quote, a person,
 * a date, a commitment or a question to ask. So this probe asks only what it can answer:
 *   1. one request per sentence: is it finished money (the `none` cases are not), its category, its kind, its flow;
 *   2. a second request: the subcategory inside the category it picked.
 * Sentences whose gold has more than one event are asked question 1's "is it money" only, and counted apart: the
 * API has no way to say which words belong to which event.
 *
 * The key comes from GEMINI_API_KEY in the environment and nowhere else. Sentences are sent to Google; on a free key
 * Google may use them to improve its products, so run it on the labelled sets only, never on users' data.
 * The probe prints scores and ids, never sentence text.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { MOVEMENT_KINDS, type MovementKind } from "../../../contracts/ledger-movement";
import { TAXONOMY, taxonomyCategory } from "../../../contracts/taxonomy";
import { categoryRight, kindRight, subRight } from "./score";
import { loadSet, type EvalCase } from "./set";

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/decisions";
/** Google's paid-tier price for gemini-decision-2, December 2026: input only, output is always 0. */
const USD_PER_MILLION_INPUT = 0.1;

const KIND_CRITERIA: Record<MovementKind, string> = {
  spending: "Bought or paid for something (a purchase, a bill, a service, a fee, a gift bought for someone).",
  income: "Earned or received money as their own (salary, sales, freelance, a gift of money, selling something they owned).",
  personal_transfer: "Money sent to or received from a person outside the family with no reason said.",
  loan: "Lent money, repaid a debt or paid a cash-loan instalment (out); borrowed, or got a debt paid back (in).",
  gam3eya: "A rotating savings group (جمعية): paid the share (out) or received the payout (in).",
  own_transfer: "Moved money between their own accounts, wallets or savings.",
  cash_transfer: "Withdrew cash from a bank or wallet (out), or deposited cash (in).",
  card_payment: "Paid off a credit card bill.",
  investment: "Bought (out) or sold (in) gold, shares, certificates or other investments.",
  refund: "Got money back for something they had bought.",
};

const MONEY_QUESTION = {
  type: "noul",
  instructions: "This is a sentence an Egyptian user typed or said into a personal-finance app, in Egyptian Arabic, English or Franco. Does it report money that has ALREADY moved (paid, received, lent, borrowed, transferred, withdrawn)?",
  criteria: {
    true_description: "At least one money movement already happened, even if its amount is missing.",
    false_description: "Only a plan, a wish, a question, a negated or cancelled payment, or talk with no money movement.",
  },
};

function firstQuestions() {
  return {
    money: MONEY_QUESTION,
    category: {
      type: "choice",
      instructions: "What was the money for? Pick the purpose of the money movement in the sentence, as an Egyptian would mean it.",
      criteria: Object.fromEntries(TAXONOMY.map((c) => [c.id, `${c.nameAr} (${c.nameEn}). ${c.guide}`])),
    },
    kind: {
      type: "choice",
      instructions: "What kind of money movement does the sentence report?",
      criteria: Object.fromEntries(MOVEMENT_KINDS.map((k) => [k, KIND_CRITERIA[k]])),
    },
    flow: {
      type: "choice",
      instructions: "Did the money leave the user or come to the user?",
      criteria: { out: "The money left the user (paid, sent, lent, spent, withdrew from the main pocket).", in: "The money came to the user (received, earned, borrowed, got back)." },
    },
  };
}

function subQuestion(categoryId: string) {
  const category = taxonomyCategory(categoryId);
  if (!category || category.subs.length < 2) return null;
  return {
    sub: {
      type: "choice",
      instructions: `The money was for «${category.nameAr}». Which subcategory fits best?`,
      criteria: Object.fromEntries(category.subs.map((s) => [s.id, `${s.nameAr} (${s.nameEn}). ${s.guide}`.trim()])),
    },
  };
}

interface Answer { noul?: number; choice?: string; confidence?: number; probabilities?: Record<string, number> }
interface Reply { answers: Record<string, Answer>; usage?: { total_input_tokens?: number } }

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function ask(key: string, model: string, input: string, questions: object): Promise<{ reply: Reply; ms: number }> {
  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    const response = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ model, input, questions }),
    });
    const ms = Date.now() - started;
    if (response.ok) return { reply: await response.json() as Reply, ms };
    const body = await response.text();
    if ((response.status === 429 || response.status >= 500) && attempt < 4) {
      await sleep(15_000 * (attempt + 1));
      continue;
    }
    // Google's error message names the broken rule; it does not echo the sentence.
    throw new Error(`HTTP ${response.status}: ${body.slice(0, 400)}`);
  }
}

interface CaseRow {
  id: string;
  expect: EvalCase["expect"];
  goldEvents: number;
  moneyProbability: number;
  moneyRight: boolean;
  category?: string; categoryConfidence?: number; categoryRight?: boolean;
  kind?: string; kindRight?: boolean;
  flow?: string; flowRight?: boolean;
  sub?: string; subRight?: boolean;
  allRight?: boolean;
  inputTokens: number;
  ms: number;
  error?: string;
}

function option(name: string, fallback: string | null): string | null {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const pct = (n: number, d: number) => d === 0 ? "-" : `${(100 * n / d).toFixed(1)}% (${n}/${d})`;
const mean = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0;
const p95 = (values: number[]) => values.length ? [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * 0.95))] : 0;

async function main() {
  const key = process.env.GEMINI_API_KEY ?? "";
  if (!key || key === "test") throw new Error("GEMINI_API_KEY is not set");
  const setPath = resolve(option("set", "api/qa/understanding/locked-set.json")!);
  const model = option("model", "gemini-decision-2")!;
  const rpm = Number(option("rpm", "20"));
  const limit = option("limit", null);
  const set = loadSet(setPath);
  const cases = limit ? set.cases.slice(0, Number(limit)) : set.cases;
  const gap = 60_000 / Math.max(1, rpm);
  const rows: CaseRow[] = [];
  let lastStart = 0;
  const pace = async () => {
    const wait = lastStart + gap - Date.now();
    if (wait > 0) await sleep(wait);
    lastStart = Date.now();
  };

  for (const item of cases) {
    const gold = item.events.length === 1 ? item.events[0] : null;
    const row: CaseRow = { id: item.id, expect: item.expect, goldEvents: item.events.length, moneyProbability: 0, moneyRight: false, inputTokens: 0, ms: 0 };
    try {
      await pace();
      const first = await ask(key, model, item.text, gold ? firstQuestions() : { money: MONEY_QUESTION });
      const a = first.reply.answers;
      row.inputTokens += first.reply.usage?.total_input_tokens ?? 0;
      row.ms = first.ms;
      row.moneyProbability = a.money?.noul ?? 0;
      row.moneyRight = (row.moneyProbability >= 0.5) === (item.events.length > 0);
      if (gold) {
        row.category = a.category?.choice ?? "";
        row.categoryConfidence = a.category?.confidence ?? 0;
        row.kind = a.kind?.choice ?? "";
        row.flow = a.flow?.choice ?? "";
        row.categoryRight = categoryRight(gold, { category: row.category });
        row.kindRight = kindRight(gold, { kind: row.kind as MovementKind, category: row.category });
        row.flowRight = row.flow === gold.flow;
        const subAsk = subQuestion(row.category);
        if (subAsk) {
          await pace();
          const second = await ask(key, model, item.text, subAsk);
          row.inputTokens += second.reply.usage?.total_input_tokens ?? 0;
          row.ms += second.ms;
          row.sub = second.reply.answers.sub?.choice ?? "";
        } else {
          row.sub = "other";
        }
        row.subRight = subRight(gold, { category: row.category, sub: row.sub });
        row.allRight = row.moneyRight && row.categoryRight && row.kindRight && row.flowRight;
      }
    } catch (err) {
      row.error = err instanceof Error ? err.message : String(err);
    }
    rows.push(row);
    process.stdout.write(`${row.id} ${row.error ? "error" : row.allRight === false ? "wrong" : "ok"}\n`);
  }

  const done = rows.filter((r) => !r.error);
  const single = done.filter((r) => r.goldEvents === 1);
  const multi = done.filter((r) => r.goldEvents > 1);
  const count = (list: CaseRow[], pick: (r: CaseRow) => boolean | undefined) => list.filter((r) => pick(r)).length;
  const tokens = done.map((r) => r.inputTokens);
  const doubtConf = single.filter((r) => r.expect === "doubt").map((r) => r.categoryConfidence ?? 0);
  const clearConf = single.filter((r) => r.expect === "clear").map((r) => r.categoryConfidence ?? 0);
  const wrongConf = single.filter((r) => r.categoryRight === false).map((r) => r.categoryConfidence ?? 0);

  const report = [
    `# ${model} on ${set.name}`,
    "",
    `Generated ${new Date().toISOString()} · ${cases.length} cases · ${rows.length - done.length} failed requests`,
    "",
    "| Measure | Result |",
    "| :-- | --: |",
    `| Money or not (all cases) | ${pct(count(done, (r) => r.moneyRight), done.length)} |`,
    `| Category (single-event cases) | ${pct(count(single, (r) => r.categoryRight), single.length)} |`,
    `| Subcategory | ${pct(count(single, (r) => r.subRight), single.length)} |`,
    `| Kind | ${pct(count(single, (r) => r.kindRight), single.length)} |`,
    `| Flow (out/in) | ${pct(count(single, (r) => r.flowRight), single.length)} |`,
    `| Money + category + kind + flow all right | ${pct(count(single, (r) => r.allRight), single.length)} |`,
    `| Sentences with 2+ events (cannot be split, not scored) | ${multi.length} |`,
    `| Category confidence: clear / doubt / wrong answers | ${mean(clearConf).toFixed(2)} / ${mean(doubtConf).toFixed(2)} / ${mean(wrongConf).toFixed(2)} |`,
    `| Input tokens per sentence (mean) | ${Math.round(mean(tokens))} |`,
    `| Cost per 1,000 sentences at $${USD_PER_MILLION_INPUT}/1M | $${(mean(tokens) * 1000 * USD_PER_MILLION_INPUT / 1e6).toFixed(4)} |`,
    `| Latency per sentence p95 (both requests) | ${p95(done.map((r) => r.ms))} ms |`,
    "",
    "Not measured because the API cannot produce them: amount, the split into events, quote, person, commitment, wallet, date, the question to ask.",
    "",
    "## Wrong single-event cases",
    "",
    "| id | expect | category | sub | kind | flow | confidence |",
    "| :-- | :-- | :-- | :-- | :-- | :-- | --: |",
    ...single.filter((r) => !r.allRight || !r.subRight).map((r) =>
      `| ${r.id} | ${r.expect} | ${r.categoryRight ? "✓" : r.category} | ${r.subRight ? "✓" : r.sub} | ${r.kindRight ? "✓" : r.kind} | ${r.flowRight ? "✓" : r.flow} | ${(r.categoryConfidence ?? 0).toFixed(2)} |`),
    ...(rows.some((r) => r.error) ? ["", "## Failed requests", "", ...rows.filter((r) => r.error).map((r) => `- ${r.id}: ${r.error}`)] : []),
    "",
  ].join("\n");

  const out = resolve(option("out", join(".agents", "rebuild", "eval", `decision-${model}-${Date.now()}`))!);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "report.md"), report);
  writeFileSync(join(out, "results.json"), JSON.stringify(rows, null, 2));
  process.stdout.write(`\n${report}\nWritten to ${out}\n`);
}

main().catch((err: unknown) => {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
