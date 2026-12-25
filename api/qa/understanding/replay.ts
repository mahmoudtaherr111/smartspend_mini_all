/**
 * Replays recorded model replies through the reader the app uses: the parser, the guard, the policy, the bridge and
 * the items a save receives. No model, key, database or cost, so it runs on every change (`replay.test.ts`, the
 * `classification-quality` job).
 *
 * `recorded-replies.json` holds what a real model answered for a labelled set; `replay-baseline.json` holds what the
 * code made of each answer, the totals, and a fingerprint of the instructions sent with every sentence. A change of
 * the code that changes any answer shows as a difference of that file, to be reviewed like code; a change of the
 * instructions is refused until PROMPT_VERSION moves, because no replay can say what a model does with new words.
 *
 *   npm run eval:understand:replay -- --from <run folder>   replaces the replies with a finished run of eval:understand
 *   npm run eval:understand:replay -- --freeze              writes the baseline after a reviewed change
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { LlmResponse, LlmRoute } from "../../lib/llm-router";
import type { Understanding } from "../../lib/understanding/engine";
import type { RecordedItem } from "../../services/recording/types";
import { readJsonl, readMeta, RESULTS_FILE } from "./report";
import { caseContext, prepareScriptEnv, toCaseResult } from "./run";
import { aggregate, type CaseResult, type PredictedEvent } from "./score";
import { loadSet, type EvalCase, type EvalSet } from "./set";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../../..");
export const REPLIES_PATH = join(HERE, "recorded-replies.json");
export const BASELINE_PATH = join(HERE, "replay-baseline.json");
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export interface RecordedReplies {
  /** Where the replies come from, for a reader of the file. */
  note?: string;
  /** Repository path of the labelled set the replies answer. */
  set: string;
  model: string;
  /** The versions the model was asked with. */
  versions: Record<string, string>;
  /** Case id to the day it ran on and the reply as the model wrote it. */
  replies: Record<string, { today: string; reply: unknown }>;
}

export interface ReplayBaseline {
  prompt: { version: string; full: string; compact: string };
  totals: { cases: number; saved: number; wronglySaved: number; correctlySaved: number; asked: number };
  /** Case id to the outcome, why, and each item as the ledger would receive it. */
  cases: Record<string, string>;
}

const readJson = <T>(path: string): T => JSON.parse(readFileSync(path, "utf8")) as T;
export const loadReplies = () => readJson<RecordedReplies>(REPLIES_PATH);
export const loadBaseline = () => readJson<ReplayBaseline>(BASELINE_PATH);

const route: LlmRoute = { slug: "recorded", protocol: "openai", baseUrl: "", apiKey: "none", model: "recorded", priority: 0 };

/** One sentence read with `reply` standing in for the model. */
export async function readRecorded(item: EvalCase, recorded: { today: string; reply: unknown }): Promise<{ understanding: Understanding; items: RecordedItem[] }> {
  const { understand } = await import("../../lib/understanding/engine");
  const { assembleContext } = await import("../../lib/understanding/reading-context");
  const { toParsedItems } = await import("../../services/recording/items");
  const day = { day: recorded.today, weekday: WEEKDAYS[new Date(`${recorded.today}T12:00:00Z`).getUTCDay()] };
  const context = caseContext(item, day, false, assembleContext);
  const text = typeof recorded.reply === "string" ? recorded.reply : JSON.stringify(recorded.reply);
  const none = { promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0 };
  const execute = async (): Promise<LlmResponse> => ({ text, ...none, route, latencyMs: 0, attempts: [], attemptTotals: none, degradedSchema: false });
  const understanding = await understand({ text: item.text, context, settings: { understanding_auto_save: "true" }, routes: [route] }, { execute });
  return { understanding, items: toParsedItems(understanding, { people: context.people, today: recorded.today, now: new Date(`${recorded.today}T12:00:00Z`) }) };
}

/** What the ledger would receive, in one line a reviewer can read. */
function lineOf({ understanding, items }: Awaited<ReturnType<typeof readRecorded>>): string {
  const reasons = [...new Set([...understanding.reasons, ...understanding.events.flatMap((event) => event.reasons)])];
  const rows = items.map((item) => [
    item.amount, item.type, item.direction, `${item.category}/${item.subCategory}`, item.person_mentioned, item.date?.slice(0, 10),
  ].filter((part) => part !== undefined && part !== "").join(" "));
  return [understanding.outcome, reasons.join(","), ...rows].filter(Boolean).join(" | ");
}

export async function promptFingerprints(): Promise<ReplayBaseline["prompt"]> {
  const { buildSystemPrompt, PROMPT_VERSION } = await import("../../lib/understanding/prompt");
  const { READING_SCHEMA } = await import("../../lib/understanding/contract");
  const print = (detail: "full" | "compact") =>
    createHash("sha256").update(buildSystemPrompt(detail).replace(/\r\n/g, "\n")).update(JSON.stringify(READING_SCHEMA)).digest("hex").slice(0, 16);
  return { version: PROMPT_VERSION, full: print("full"), compact: print("compact") };
}

export async function replay(set: EvalSet, recorded: RecordedReplies): Promise<ReplayBaseline> {
  const cases: Record<string, string> = {};
  const results: CaseResult[] = [];
  for (const item of set.cases) {
    const answer = recorded.replies[item.id];
    if (!answer) continue;
    const read = await readRecorded(item, answer);
    cases[item.id] = lineOf(read);
    results.push(toCaseResult(item, read.understanding, answer.today, 0, 0));
  }
  const { aggregate: total } = aggregate(set, results);
  return {
    prompt: await promptFingerprints(),
    totals: {
      cases: results.length, saved: total.outcomes.save, wronglySaved: total.wrongAutoSave.count,
      correctlySaved: total.correctSave.count, asked: total.outcomes.ask,
    },
    cases,
  };
}

/** A reply rebuilt from a run that kept only its events: the shape a model writes, with no list of other numbers. */
function replyOfEvents(events: readonly PredictedEvent[], question: string | undefined): Record<string, unknown> {
  return {
    e: events.map((event) => ({
      q: event.quote, a: event.amount, k: event.kind, f: event.flow, c: event.category, s: event.sub, w: event.what,
      p: event.person, pr: event.personRole, pl: event.personRelation ?? "",
      ...(event.commitment ? { cm: event.commitment, i: event.installments } : event.installments ? { i: event.installments } : {}),
      ...(event.wallet ? { wl: event.wallet } : {}), ...(event.date ? { d: event.date } : {}), db: event.doubt,
    })),
    ...(!events.length && question ? { ask: question, about: "purpose" } : {}),
  };
}

export function repliesOfRun(dir: string): RecordedReplies {
  const meta = readMeta(dir);
  const { rows } = readJsonl<CaseResult>(join(dir, RESULTS_FILE));
  if (!meta || !rows.length) throw new Error(`${dir} holds no finished run`);
  const extract = (reply: string): unknown => {
    try {
      return JSON.parse(reply);
    } catch {
      return reply;
    }
  };
  return {
    set: meta.setPath.replace(/\\/g, "/"),
    model: meta.route.model,
    versions: rows[0].versions,
    replies: Object.fromEntries(rows.map((row) => [row.id, {
      today: row.today,
      reply: row.reply !== undefined ? extract(row.reply) : replyOfEvents(row.events, row.question),
    }])),
  };
}

async function main(argv: string[]): Promise<number> {
  prepareScriptEnv();
  const say = (line: string) => process.stdout.write(`${line}\n`);
  const from = argv.indexOf("--from");
  if (from >= 0) {
    const recorded = repliesOfRun(resolve(argv[from + 1] ?? ""));
    writeFileSync(REPLIES_PATH, `${JSON.stringify(recorded).replace(/("(?:[A-Z]+-[\w-]+)":\{"today")/g, "\n$1")}\n`);
    say(`${Object.keys(recorded.replies).length} replies of ${recorded.model} written to ${relative(REPO_ROOT, REPLIES_PATH)}`);
  }
  const recorded = loadReplies();
  const now = await replay(loadSet(join(REPO_ROOT, recorded.set)), recorded);
  if (argv.includes("--freeze") || from >= 0) {
    const frozen = existsSync(BASELINE_PATH) ? loadBaseline().prompt : null;
    if (frozen && frozen.version === now.prompt.version && JSON.stringify(frozen) !== JSON.stringify(now.prompt)) {
      throw new Error("The instructions changed under the same PROMPT_VERSION: bump it in api/lib/understanding/prompt.ts first.");
    }
    writeFileSync(BASELINE_PATH, `${JSON.stringify(now, null, 2)}\n`);
    say(`Baseline written: ${JSON.stringify(now.totals)}`);
    return 0;
  }
  const before = loadBaseline();
  const changed = Object.keys({ ...before.cases, ...now.cases }).filter((id) => before.cases[id] !== now.cases[id]);
  changed.forEach((id) => say(`${id}\n  was ${before.cases[id]}\n  now ${now.cases[id]}`));
  say(`${JSON.stringify(now.totals)}${changed.length ? `, ${changed.length} answers differ from the baseline` : ", as the baseline"}`);
  return changed.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
