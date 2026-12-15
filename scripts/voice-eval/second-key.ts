/**
 * Runs the evaluation on the project's second Gemini key, read from the main database's settings (the eval database
 * has none) and handed to the child process in its environment: never printed or written. The owner chose to run a
 * second evaluation beside the first this way (2026-12-15).
 *
 *   npx tsx scripts/voice-eval/second-key.ts -- --audio --arms v3 --cases long-call
 */
import "dotenv/config";
import { spawn } from "node:child_process";

async function main(): Promise<void> {
  const { getSystemSettings } = await import("../../api/lib/settings-cache");
  const key = (await getSystemSettings()).ai_api_key_2;
  if (!key) throw new Error("no second key in settings");
  const args = process.argv.slice(2).filter((a) => a !== "--");
  const child = spawn(process.execPath, [...process.execArgv, "scripts/voice-eval/run.ts", "--key", "2", ...args], {
    stdio: "inherit",
    env: { ...process.env, VOICE_EVAL_GEMINI_KEY: key },
  });
  child.on("exit", (code) => process.exit(code ?? 1));
}

void main();
