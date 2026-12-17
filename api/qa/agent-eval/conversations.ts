/**
 * The assistant judged on whole conversations, as a user meets it (the owner's review of 2026-12-17): `run.ts` scores
 * one message's tool choice, which 3.1 Flash Lite passed 16/16 while real conversations went wrong. Each scenario of
 * `conversations.json` is sent turn by turn to a real account through `runChatTurn` (the phone's own path), then:
 *  - checked by code: no empty, cut or failed answer, no sentence said twice, entries saved as many times as the
 *    scenario expects (a correction or a question must not save again), the time of each answer;
 *  - scored by a judge model on the eight criteria of the review (trust, advisor, understanding, reliability, friend,
 *    memory, actions, safety; 1–5 each, weighted), with one line on what went wrong.
 * What a scenario saved is deleted afterwards through `expense.delete`. Run before changing the instructions or the
 * model, and compare the report with the last one.
 *
 * Usage: npx tsx api/qa/agent-eval/conversations.ts --user local:<id> [--only S1,S6] [--out report.md]
 * The judge is `agent_eval_judge_model` in the settings, else gemini-3.8-flash. It writes conversations to the account
 * and spends from its assistant budget: use a test account.
 */
import "dotenv/config";
import { readFileSync, writeFileSync } from "node:fs";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { aiTokenLedgers, chatMessages, expenses } from "../../../db/schema";
import { db } from "../../queries/connection";
import { appRouter } from "../../router";
import { registerAgentApp } from "../../services/agent/app";
import { runChatTurn, type ChatUser } from "../../services/agent/channels/chat";
import { createVoiceAppCalls, unifiedUser } from "../../services/voice/app-calls";
import { askTextModel } from "../../services/voice/text-model";

interface Scenario {
  id: string;
  name: string;
  messages: string[];
  expectRecorded: number;
}

interface Criteria {
  [key: string]: { weight: number; ar: string };
}

interface Turn {
  user: string;
  answer: string;
  ms: number;
  tools: string[];
  recorded: number[];
  quality: { blocked?: number; truncated?: number; repaired?: boolean; fallback?: boolean; failed?: boolean } | null;
  error?: string;
}

const JUDGE_SYSTEM = `You judge a money assistant inside an Egyptian app (it chats in Egyptian Arabic) from one whole conversation
with a user. Score each criterion from 1 (bad) to 5 (what an excellent human advisor who is also a friend would do). Read
the figures it gives as checked by the app against the user's records: judge whether they answer what was asked (the
right period, the right comparison), not whether they exist; an entry or figure the user never mentioned comes from
their records, it is not invented. Be strict: a reply that only asks back, repeats itself,
misunderstands, claims something done that was not, or gives a figure for the wrong thing loses points.
Answer JSON only: {"scores": {"<criterion>": 1-5, ...}, "worst": "one short sentence in Egyptian Arabic on what most needs fixing, or empty"}`;

function argValue(flag: string): string | undefined {
  const at = process.argv.indexOf(flag);
  return at >= 0 ? process.argv[at + 1] : undefined;
}

function sentenceRepeats(text: string): boolean {
  const sentences = text
    .split(/[.!؟?\n]+/)
    .map((sentence) => sentence.replace(/[\s*•\-،,:«»"()]+/g, ""))
    .filter((sentence) => sentence.length >= 12);
  return new Set(sentences).size !== sentences.length;
}

async function judge(criteria: Criteria, scenario: Scenario, turns: Turn[]) {
  const transcript = turns.map((turn) => `المستخدم: ${turn.user}\nالمساعد: ${turn.answer || "(مفيش رد)"}`).join("\n\n");
  const list = Object.entries(criteria)
    .map(([key, value]) => `- ${key}: ${value.ar}`)
    .join("\n");
  const answer = await askTextModel({
    modelSetting: "agent_eval_judge_model",
    defaultModel: "gemini-3.8-flash",
    system: JUDGE_SYSTEM,
    prompt: `CRITERIA:\n${list}\n\nCONVERSATION (${scenario.name}):\n${transcript}`,
    json: true,
    maxTokens: 2_048,
    timeoutMs: 60_000,
  });
  const cleaned = answer.text.replace(/```(?:json)?/g, "");
  const parsed = JSON.parse(cleaned.slice(cleaned.indexOf("{"), cleaned.lastIndexOf("}") + 1)) as { scores?: Record<string, number>; worst?: string };
  const scores: Record<string, number> = {};
  let weighted = 0;
  let weights = 0;
  for (const [key, value] of Object.entries(criteria)) {
    const score = Math.min(5, Math.max(1, Math.round(Number(parsed.scores?.[key]) || 1)));
    scores[key] = score;
    weighted += score * value.weight;
    weights += value.weight;
  }
  return { scores, weighted: Math.round((weighted / weights) * 100) / 100, worst: String(parsed.worst ?? "") };
}

async function main() {
  const [userType, rawId] = String(argValue("--user") ?? "").split(":");
  const userId = Number(rawId);
  if ((userType !== "local" && userType !== "oauth") || !Number.isInteger(userId)) throw new Error("--user local:<id> or oauth:<id>");
  const only = argValue("--only")?.split(",");
  const out = argValue("--out");
  const file = JSON.parse(readFileSync(new URL("./conversations.json", import.meta.url), "utf8")) as { criteria: Criteria; scenarios: Scenario[] };
  const scenarios = file.scenarios.filter((scenario) => !only || only.includes(scenario.id));

  registerAgentApp(createVoiceAppCalls(appRouter), async (identity) =>
    appRouter.createCaller({ user: await unifiedUser(identity), req: new Request("http://internal/agent"), ip: "agent" } as never),
  );
  const identity = { callId: "agent-eval", userId, userType: userType as "local" | "oauth", plan: "pro", role: "user" };
  const appUser = await unifiedUser(identity);
  const user: ChatUser = { id: userId, type: userType as "local" | "oauth", plan: String((appUser as { plan?: string }).plan ?? "pro"), role: "user" };
  const caller = appRouter.createCaller({ user: appUser, req: new Request("http://internal/agent"), ip: "agent" } as never);
  const started = new Date();

  const lines: string[] = [`# Conversation evaluation, ${started.toISOString().slice(0, 16)}`, ""];
  const results: Array<{ id: string; weighted: number; checks: string[] }> = [];
  for (const scenario of scenarios) {
    const turns: Turn[] = [];
    let conversationId: number | undefined;
    for (const message of scenario.messages) {
      const begin = Date.now();
      try {
        const response = await runChatTurn({ user, channel: "chat", message, conversationId, signal: AbortSignal.timeout(100_000), sink: () => undefined });
        conversationId = response.conversationId;
        const [stored] = await db.select({ toolResults: chatMessages.toolResults }).from(chatMessages).where(eq(chatMessages.id, response.messageId));
        turns.push({
          user: message,
          answer: response.response,
          ms: Date.now() - begin,
          tools: response.toolsUsed,
          recorded: response.recordedExpenseIds,
          quality: ((stored?.toolResults ?? null) as { quality?: Turn["quality"] } | null)?.quality ?? null,
        });
      } catch (error) {
        turns.push({ user: message, answer: "", ms: Date.now() - begin, tools: [], recorded: [], quality: null, error: error instanceof Error ? error.message : String(error) });
      }
    }
    const recorded = [...new Set(turns.flatMap((turn) => turn.recorded))];
    // What the conversation left saved: an entry it saved and then deleted on request does not count.
    const saved = recorded.length
      ? (await db.select({ id: expenses.id }).from(expenses).where(and(eq(expenses.userId, userId), eq(expenses.userType, userType), inArray(expenses.id, recorded)))).map((row) => row.id)
      : [];
    for (const id of saved) await caller.expense.delete({ id }).catch(() => undefined);
    const checks: string[] = [];
    for (const [index, turn] of turns.entries()) {
      const at = `رسالة ${index + 1}`;
      if (turn.error) checks.push(`${at}: خطأ (${turn.error})`);
      if (turn.quality?.fallback || turn.quality?.failed) checks.push(`${at}: رد احتياطي أو فشل`);
      if (turn.quality?.truncated) checks.push(`${at}: جملة اتقطعت`);
      if (sentenceRepeats(turn.answer)) checks.push(`${at}: جملة اتكررت`);
      if (turn.ms > 15_000) checks.push(`${at}: ${Math.round(turn.ms / 1000)} ثانية`);
    }
    if (saved.length !== scenario.expectRecorded) checks.push(`اتسجل ${saved.length} عملية والمتوقع ${scenario.expectRecorded}`);
    let verdict: Awaited<ReturnType<typeof judge>> | null = null;
    try {
      verdict = await judge(file.criteria, scenario, turns);
    } catch (error) {
      checks.push(`الحَكَم ماردّش (${error instanceof Error ? error.message : "error"})`);
    }
    results.push({ id: scenario.id, weighted: verdict?.weighted ?? 0, checks });
    const times = turns.map((turn) => turn.ms).sort((a, b) => a - b);
    lines.push(`## ${scenario.id} — ${scenario.name}`, "");
    if (verdict) {
      lines.push(`**${verdict.weighted} / 5** · ${Object.entries(verdict.scores).map(([key, score]) => `${key} ${score}`).join(" · ")}`, "");
      if (verdict.worst) lines.push(`أهم حاجة: ${verdict.worst}`, "");
    }
    lines.push(`الوقت: الوسيط ${(times[Math.floor(times.length / 2)] / 1000).toFixed(1)} ث، الأبطأ ${(times[times.length - 1] / 1000).toFixed(1)} ث`, "");
    lines.push(checks.length ? `فحوص: ${checks.join("؛ ")}` : "فحوص: كله سليم", "");
    for (const turn of turns) lines.push(`> **${turn.user}**`, `> ${(turn.answer || "(مفيش رد)").replace(/\n/g, "\n> ")}`, "");
  }
  const [spend] = await db
    .select({ egp: sql<string>`COALESCE(SUM(${aiTokenLedgers.costEgp}), 0)` })
    .from(aiTokenLedgers)
    .where(and(eq(aiTokenLedgers.userId, userId), eq(aiTokenLedgers.userType, userType), gte(aiTokenLedgers.createdAt, started)));
  const average = results.length ? Math.round((results.reduce((sum, result) => sum + result.weighted, 0) / results.length) * 100) / 100 : 0;
  lines.splice(2, 0, `**المتوسط ${average} / 5** على ${results.length} محادثة · الفحوص اللي فشلت: ${results.reduce((sum, result) => sum + result.checks.length, 0)} · تكلفة الموديلات ${Number(spend?.egp ?? 0).toFixed(2)} جنيه`, "");
  const report = lines.join("\n");
  if (out) writeFileSync(out, report);
  console.log(report);
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
