import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  checkSettingDefaults,
  findSettingDefaultMismatches,
  parseRegistryDefaults,
} from "../../scripts/knowledge/setting-defaults";

function tempRoot(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "smartspend-setting-defaults-"));
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  }
  return root;
}

describe("system setting defaults checker", () => {
  const registry = parseRegistryDefaults(`
    export const SETTINGS = [
      { key: "understanding_auto_save", default: "true" },
      { key: "capture_questions_enabled", default: "true" },
      { key: "whatsapp_otp_daily_global_cap", default: "1000" },
      { key: "voice_model", default: "gemini-4-live" },
      { key: "password_reset_wait_hours", default: "24" },
      { key: "whatsapp_otp_enabled", default: "false" },
    ];
  `);

  it("flags pages whose stated default no longer matches the registry", () => {
    const doc = [
      "Recording starts in review mode: `understanding_auto_save` defaults to false.",
      "Another line: `whatsapp_otp_daily_global_cap`, default 500.",
      "Wait: `password_reset_wait_hours` (12 by default).",
      "Model: `voice_model` default `gemini-2.5-flash`.",
      "Toggle: `capture_questions_enabled` (off unless set to `true`).",
      "Arabic: `whatsapp_otp_enabled` الافتراضي true.",
    ].join("\n");

    const mismatches = findSettingDefaultMismatches("docs/systems/example.md", doc, registry);
    expect(mismatches.map((m) => [m.line, m.key, m.claimed, m.registryDefault])).toEqual([
      [1, "understanding_auto_save", "false", "true"],
      [2, "whatsapp_otp_daily_global_cap", "500", "1000"],
      [3, "password_reset_wait_hours", "12", "24"],
      [4, "voice_model", "gemini-2.5-flash", "gemini-4-live"],
      [5, "capture_questions_enabled", "false", "true"],
      [6, "whatsapp_otp_enabled", "true", "false"],
    ]);
  });

  it("accepts matching defaults including formatted numbers and on/off phrasing", () => {
    const doc = [
      "`understanding_auto_save` defaults to true.",
      "`whatsapp_otp_daily_global_cap`, default 1,000.",
      "`password_reset_wait_hours` (24 by default).",
      "`voice_model` default `gemini-4-live`.",
      "`capture_questions_enabled` (on unless set to `false`).",
      "`whatsapp_otp_enabled` الافتراضي false.",
    ].join("\n");

    expect(findSettingDefaultMismatches("docs/systems/example.md", doc, registry)).toEqual([]);
  });

  it("detects when flipping a single default in the registry makes citing pages fail", () => {
    const rootBefore = tempRoot({
      "api/lib/system-settings-registry.ts": `{ key: "understanding_auto_save", default: "true" }\n`,
      "docs/systems/expense-capture.md": "Clean items save immediately (`understanding_auto_save` defaults to true).\n",
      "docs/ar/systems/expense-capture.md": "الإعداد `understanding_auto_save` الافتراضي true.\n",
    });
    expect(checkSettingDefaults(rootBefore)).toEqual([]);

    const rootAfter = tempRoot({
      "api/lib/system-settings-registry.ts": `{ key: "understanding_auto_save", default: "false" }\n`,
      "docs/systems/expense-capture.md": "Clean items save immediately (`understanding_auto_save` defaults to true).\n",
      "docs/ar/systems/expense-capture.md": "الإعداد `understanding_auto_save` الافتراضي true.\n",
    });
    expect(checkSettingDefaults(rootAfter)).toEqual([
      'docs/systems/expense-capture.md:1: `understanding_auto_save` states default "true", registry has "false"',
      'docs/ar/systems/expense-capture.md:1: `understanding_auto_save` states default "true", registry has "false"',
    ]);
  });

  it("passes on the repository's current system docs", () => {
    expect(checkSettingDefaults(process.cwd())).toEqual([]);
  });
});
