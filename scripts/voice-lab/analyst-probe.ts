/**
 * Checks which text models the analyst can reach on the project's keys right now (free-tier daily quotas run out):
 *   npx tsx scripts/voice-lab/analyst-probe.ts
 * Prints each model's answer status per key slot; never a key.
 */
import * as dotenv from "dotenv";

dotenv.config();

async function main() {
  const { analystKeys } = await import("../../api/services/voice/analyst/gemini");
  const { GEMINI_TEXT_MODELS, VOICE_ANALYST_MODELS } = await import("../../contracts/voice-models");
  const keys = await analystKeys();
  const models = [...new Set([...VOICE_ANALYST_MODELS, ...GEMINI_TEXT_MODELS].map((m) => m.id))];
  for (const model of models) {
    const statuses: string[] = [];
    for (const [index, key] of keys.entries()) {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: "قول كلمة واحدة: تمام" }] }],
          generationConfig: { maxOutputTokens: 50, thinkingConfig: { thinkingLevel: "LOW" } },
        }),
      });
      const text = res.ok ? "" : (await res.text()).slice(0, 80).replace(/\s+/g, " ");
      statuses.push(`key${index + 1}:${res.status}${text ? ` ${text}` : ""}`);
    }
    console.log(model, "→", statuses.join(" | "));
  }
  process.exit(0);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
