import "dotenv/config";

import { mkdirSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { retrieveMemoryContext } from "../services/ai-memory";
import { runChatTurn } from "../services/agent/channels/chat";
import { searchSiteGuide } from "../services/site-guide/retriever";
import {
  seedAICenterQA,
  type AICenterQASeedResult,
} from "./ai-center-qa-seed";

interface QACaseResult {
  name: string;
  ok: boolean;
  durationMs: number;
  details?: Record<string, unknown>;
  error?: string;
}

interface QARunResult {
  ok: boolean;
  generatedAt: string;
  seed: AICenterQASeedResult;
  cases: QACaseResult[];
}

function directRun(): boolean {
  return Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function asNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function embeddingRows(cacheHits: string[]): number {
  const hit = cacheHits.find((item) => item.startsWith("embedding:rows:"));
  return hit ? asNumber(hit.split(":").at(-1)) : 0;
}

async function runCase(name: string, execute: () => Promise<Record<string, unknown> | void>): Promise<QACaseResult> {
  const startedAt = Date.now();
  try {
    const details = (await execute()) ?? {};
    return { name, ok: true, durationMs: Date.now() - startedAt, details };
  } catch (error) {
    return {
      name,
      ok: false,
      durationMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function runAgentCase(
  seed: AICenterQASeedResult,
  options: { message: string; expectedTool?: string },
): Promise<Record<string, unknown>> {
  const turn = await runChatTurn({
    user: {
      id: seed.user.id,
      type: seed.user.userType === "local" ? "local" : "oauth",
      plan: seed.user.plan,
      role: "user",
    },
    channel: "chat",
    message: options.message,
    signal: AbortSignal.timeout(60_000),
    sink: () => undefined,
  });
  assert(turn.response.trim().length > 0, "Expected non-empty agent response");
  if (options.expectedTool) {
    assert(
      turn.toolsUsed.includes(options.expectedTool),
      `Expected tool ${options.expectedTool}, got [${turn.toolsUsed.join(", ")}]`,
    );
  }
  return {
    conversationId: turn.conversationId,
    model: turn.model,
    toolsUsed: turn.toolsUsed,
    tokensUsed: turn.tokensUsed,
    blockKinds: turn.payload.blocks.map((b) => b.kind),
    contentPreview: turn.response.slice(0, 180),
  };
}

async function runChatMemoryRetrievalCase(seed: AICenterQASeedResult): Promise<Record<string, unknown>> {
  const result = await retrieveMemoryContext({
    userId: seed.user.id,
    userType: seed.user.userType,
    query: "coffee plan sleep plan هدف العربية",
    limit: 5,
  });
  const retrievalPolicy = asObject({
    embedding: result.cacheHits.includes("embedding:live") ? "provider_vector" : "fallback_or_cached",
    vectorRows: embeddingRows(result.cacheHits),
  });

  assert(result.facts.length > 0, "Expected memory facts for seeded chat memories");
  assert(retrievalPolicy.embedding === "provider_vector", `Expected provider_vector retrieval, got ${String(retrievalPolicy.embedding)}`);
  assert(result.cacheHits.includes("embedding:live"), `Expected embedding:live trace, got ${result.cacheHits.join(", ")}`);
  assert(embeddingRows(result.cacheHits) > 0, `Expected vector rows > 0, got ${embeddingRows(result.cacheHits)}`);

  return {
    factCount: result.facts.length,
    artifactTypes: result.artifacts.map((artifact) => artifact.type),
    retrievalPolicy,
    cacheHits: result.cacheHits,
    embeddingRows: embeddingRows(result.cacheHits),
    selected: result.facts.map((fact) => fact.value).slice(0, 5),
    errors: result.errors,
  };
}

function markdownReport(result: QARunResult): string {
  const lines = [
    "# AI Center QA Runner Last Result",
    "",
    `Generated: ${result.generatedAt}`,
    `Status: ${result.ok ? "PASS" : "FAIL"}`,
    "",
    "## Seed",
    "",
    `- User: ${result.seed.user.name} / ${result.seed.user.phone} / id ${result.seed.user.id}`,
    `- Expenses: ${result.seed.seeded.expenses}`,
    `- Wallets: ${result.seed.seeded.wallets}`,
    `- Goals: ${result.seed.seeded.goals}`,
    `- Active memories: ${result.seed.seeded.activeMemories}`,
    `- Embeddings: ${result.seed.seeded.embeddings}`,
    "",
    "## Cases",
    "",
  ];
  for (const item of result.cases) {
    lines.push(`### ${item.ok ? "PASS" : "FAIL"} - ${item.name}`, "", `- Duration: ${item.durationMs} ms`);
    if (item.error) lines.push(`- Error: ${item.error}`);
    if (item.details) {
      lines.push("", "```json", JSON.stringify(item.details, null, 2), "```");
    }
    lines.push("");
  }
  return `${lines.join("\n").trim()}\n`;
}

async function writeReport(result: QARunResult): Promise<void> {
  const reportPath = resolve(process.cwd(), ".agents/reports/AI_CENTER_QA_RUNNER_LAST_RESULT.md");
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, markdownReport(result), "utf8");
}

export async function runAICenterQA(): Promise<QARunResult> {
  const seed = await seedAICenterQA();
  const cases: QACaseResult[] = [];
  cases.push(
    await runCase("agent finance today queries ledger through money_query", () =>
      runAgentCase(seed, { message: "صرفت كام النهارده؟", expectedTool: "money_query" }),
    ),
  );
  cases.push(
    await runCase("agent food current month returns category total", () =>
      runAgentCase(seed, { message: "صرفت كام أكل الشهر ده بالظبط؟", expectedTool: "money_query" }),
    ),
  );
  cases.push(
    await runCase("chat memory recall uses vector retrieval", () =>
      runChatMemoryRetrievalCase(seed),
    ),
  );
  cases.push(
    await runCase("site guide answers from local phone-app guide", async () => {
      const guide = searchSiteGuide("إزاي أشغل تسجيل رسايل البنك تلقائي؟", 2);
      assert(guide.chunks.length > 0, "Expected site guide chunks");
      return { topTopic: guide.chunks[0]?.id, chunkCount: guide.chunks.length };
    }),
  );

  const result: QARunResult = {
    ok: cases.every((item) => item.ok),
    generatedAt: new Date().toISOString(),
    seed,
    cases,
  };
  await writeReport(result);
  return result;
}

if (directRun()) {
  runAICenterQA()
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(result.ok ? 0 : 1);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.stack || error.message : error);
      process.exit(1);
    });
}
