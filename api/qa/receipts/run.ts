/**
 * Live evaluation harness for Receipt Engine v2 (`npm run eval:receipts -- <folder> [--model=...]`).
 *
 * Runs any folder of receipt images (JPG / PNG / WebP) through the exact same single-call
 * `readReceipt()` engine used in production, printing per-image results and aggregate accuracy,
 * token usage (input, output, cached, total), latency, and EGP cost.
 */
import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { PUBLISHED_RATES } from "../../../contracts/ai-models";
import { verifyImageMagicBytes } from "../../lib/image-magic-bytes";
import type { LlmRoute } from "../../lib/llm-router";
import { mapModelName } from "../../lib/model-mapper";
import { readReceipt } from "../../lib/receipts/engine";
import { DEFAULT_RECEIPT_PRIMARY_MODEL } from "../../lib/receipts/routes";

const EGP_RATE = 48.5;

function parseArgs(argv: string[]) {
  let folder = "";
  let model = DEFAULT_RECEIPT_PRIMARY_MODEL as string;
  let rpm = 10;
  for (const arg of argv) {
    if (arg.startsWith("--model=")) model = arg.slice("--model=".length);
    else if (arg.startsWith("--rpm=")) rpm = Math.max(1, Number(arg.slice("--rpm=".length)) || 10);
    else if (!arg.startsWith("--")) folder = arg;
  }
  return { folder, model: mapModelName(model), rpm };
}

async function main() {
  const { folder, model, rpm } = parseArgs(process.argv.slice(2));
  if (!folder || !fs.existsSync(folder)) {
    process.stderr.write("Usage: npm run eval:receipts -- <image-folder> [--model=gemini-3.5-flash-lite] [--rpm=10]\n");
    process.exit(1);
  }
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    process.stderr.write("GEMINI_API_KEY is required in the environment or .env file.\n");
    process.exit(1);
  }

  const files = fs
    .readdirSync(folder)
    .filter((name) => /\.(jpe?g|png|webp)$/i.test(name))
    .sort();
  if (!files.length) {
    process.stderr.write(`No JPG/PNG/WebP images found in ${folder}\n`);
    process.exit(1);
  }

  const routes: LlmRoute[] = [{ slug: "gemini", protocol: "gemini", baseUrl: "", apiKey, model, priority: 0 }];
  const gapMs = Math.ceil(60_000 / rpm);
  const rates = PUBLISHED_RATES[model];

  let okCount = 0;
  let foreignCount = 0;
  let failCount = 0;
  let totalIn = 0;
  let totalOut = 0;
  let totalCached = 0;
  let totalTokens = 0;
  let totalUsd = 0;
  let totalLatency = 0;

  process.stdout.write(`Evaluating ${files.length} image(s) with ${model} (${rpm} rpm)...\n\n`);

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    const buf = fs.readFileSync(path.join(folder, file));
    const magic = verifyImageMagicBytes(buf);
    if (!magic.valid) {
      process.stdout.write(`[${i + 1}/${files.length}] ${file} -> SKIP (invalid image)\n`);
      continue;
    }

    const started = Date.now();
    try {
      const { result, usage } = await readReceipt({
        imageBase64: buf.toString("base64"),
        mimeType: magic.mime || "image/jpeg",
        routes,
        maxOutputTokens: 2_500,
      });
      totalIn += usage.promptTokens;
      totalOut += usage.completionTokens;
      totalCached += usage.cachedTokens;
      totalTokens += usage.totalTokens;
      totalLatency += usage.latencyMs;

      const uncachedIn = Math.max(0, usage.promptTokens - usage.cachedTokens);
      const usd = rates
        ? (uncachedIn * rates.input + usage.cachedTokens * (rates.cached ?? rates.input) + usage.completionTokens * rates.output) / 1_000_000
        : 0;
      totalUsd += usd;

      if (result.ok) {
        okCount++;
        const v2 = result.receiptV2;
        process.stdout.write(
          `[${i + 1}/${files.length}] OK      ${file} | ${v2.docType} | ${v2.totals.finalTotal} EGP (${v2.currencyConfidence}) | ` +
            `${result.category}/${result.subCategory} | mode=${v2.recommendedMode} | items=${v2.items.length} | math=${v2.mathStatus} | ` +
            `tok=${usage.totalTokens} (in:${usage.promptTokens} out:${usage.completionTokens} cache:${usage.cachedTokens}) | ${usage.latencyMs}ms | ${(usd * EGP_RATE).toFixed(3)} EGP\n`,
        );
      } else {
        if (result.code === "FOREIGN_CURRENCY") foreignCount++;
        else failCount++;
        process.stdout.write(
          `[${i + 1}/${files.length}] ${result.code.padEnd(7)} ${file} | ${result.currency ?? "-"} ${result.originalAmount ?? ""} | ` +
            `tok=${usage.totalTokens} (in:${usage.promptTokens} out:${usage.completionTokens}) | ${usage.latencyMs}ms\n`,
        );
      }
    } catch (err) {
      failCount++;
      process.stdout.write(`[${i + 1}/${files.length}] ERROR   ${file} | ${(err as Error).message}\n`);
    }

    const elapsed = Date.now() - started;
    if (i < files.length - 1 && elapsed < gapMs) {
      await new Promise((resolve) => setTimeout(resolve, gapMs - elapsed));
    }
  }

  const count = okCount + foreignCount + failCount;
  if (count > 0) {
    process.stdout.write("\n=== Summary ===\n");
    process.stdout.write(
      JSON.stringify(
        {
          model,
          images: count,
          okEgp: okCount,
          rejectedForeignCurrency: foreignCount,
          failedOrUnreadable: failCount,
          avgPromptTokens: Math.round(totalIn / count),
          avgCompletionTokens: Math.round(totalOut / count),
          avgCachedTokens: Math.round(totalCached / count),
          avgTotalTokens: Math.round(totalTokens / count),
          avgLatencyMs: Math.round(totalLatency / count),
          avgCostUsd: Number((totalUsd / count).toFixed(5)),
          avgCostEgp: Number(((totalUsd / count) * EGP_RATE).toFixed(3)),
        },
        null,
        2,
      ) + "\n",
    );
  }
}

void main();
