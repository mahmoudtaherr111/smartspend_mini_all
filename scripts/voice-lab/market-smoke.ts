/**
 * Live smoke test of the market data service (api/services/market): one lookup per kind and one in-domain search,
 * through the same code the voice server calls, with the project's own Gemini keys (settings `ai_api_key`, `_2`,
 * `_3`, tried in the text-model order). Prints each value with its source and time; never a key, never a prompt.
 *
 *   npx tsx scripts/voice-lab/market-smoke.ts [--env <path to .env>] [--only gold,fx,certificates,egx,search]
 *
 * It reads the settings from the database in DATABASE_URL and uses the Redis in REDIS_URL, so a lookup is cached for
 * everyone for its TTL (run it twice to see a cache hit). Each model lookup writes one row to the AI ledger for
 * user 0 (channel voice_market), which the admin's cost views show as a test row.
 */
import * as dotenv from "dotenv";

const args = process.argv.slice(2);
const arg = (name: string, fallback = "") => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};

dotenv.config();
if (!process.env.DATABASE_URL && arg("env")) dotenv.config({ path: arg("env") });

const ONLY = new Set(arg("only", "gold,fx,certificates,egx,search").split(","));

async function main(): Promise<void> {
  const { getMarketQuote, searchFinance } = await import("../../api/services/market");
  type Result = Awaited<ReturnType<typeof getMarketQuote>>;
  const ctx = { identity: { userId: 0, userType: "local" }, callId: `smoke-${Date.now()}` };

  const show = (title: string, result: Result | Awaited<ReturnType<typeof searchFinance>>, ms: number) => {
    console.log(`\n=== ${title} (${ms} ms) ===`);
    if (!result.ok) {
      console.log(`  no value: ${result.reason}  (cost $${result.costUsd.toFixed(5)})`);
      return;
    }
    const flags = [
      "degraded" in result && result.degraded ? "DEGRADED" : "",
      result.fromCache ? "from cache" : "looked up",
      `cost $${result.costUsd.toFixed(5)}`,
    ].filter(Boolean);
    console.log(`  ${flags.join(", ")}`);
    if ("answer" in result) console.log(`  answer: ${result.answer}`);
    for (const fact of result.facts) {
      const meta = fact.meta ? ` ${JSON.stringify(fact.meta)}` : "";
      console.log(`  - ${fact.label}: ${fact.value} ${fact.unit} [${fact.basis}${fact.stale ? ", STALE" : ""}] ${fact.source.name} ${fact.source.url.slice(0, 70)} @ ${fact.asOfDisplay}${meta}`);
    }
    if ("sources" in result) for (const source of result.sources) console.log(`  source: ${source.name} ${source.url.slice(0, 70)}`);
    for (const note of result.notes) console.log(`  note: ${note.slice(0, 160)}`);
  };

  const timed = async <T>(work: () => Promise<T>): Promise<[T, number]> => {
    const started = Date.now();
    const value = await work();
    return [value, Date.now() - started];
  };

  const runs: Array<[string, () => Promise<Result | Awaited<ReturnType<typeof searchFinance>>>, string]> = [
    ["gold: all karats, the gold pound and the ounce", () => getMarketQuote({ kind: "gold" }, ctx), "gold"],
    ["fx: US dollar, the Central Bank and the big banks", () => getMarketQuote({ kind: "fx", asset: "usd" }, ctx), "fx"],
    ["certificates: the main banks", () => getMarketQuote({ kind: "certificates" }, ctx), "certificates"],
    ["egx: EGX30", () => getMarketQuote({ kind: "egx", symbol: "EGX30" }, ctx), "egx"],
    ["search: a published rule", () => searchFinance("ايه آخر قرار لجنة السياسة النقدية بخصوص سعر الفايدة عند البنك المركزي", ctx), "search"],
  ];
  for (const [title, run, name] of runs) {
    if (!ONLY.has(name)) continue;
    const [result, ms] = await timed(run);
    show(title, result, ms);
  }
}

main()
  .catch((error: unknown) => {
    console.error("smoke failed:", error instanceof Error ? error.message : "unknown error");
    process.exitCode = 1;
  })
  .finally(() => setTimeout(() => process.exit(), 200));
