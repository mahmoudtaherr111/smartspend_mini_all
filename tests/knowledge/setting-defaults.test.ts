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
      { key: "voice_session_thinking", default: "minimal" },
      { key: "whatsapp_ack_mode", default: "reaction" },
      { key: "password_reset_wait_hours", default: "24" },
      { key: "whatsapp_otp_enabled", default: "false" },
      ...PLAN_IDS.map((plan) => ({
        key: \`chatbot_enabled_\${plan}\`,
        default: "true",
      })),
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

  it("checks backticked booleans and lowercase enum defaults without truncating them", () => {
    const doc = [
      "Auto-save: `understanding_auto_save` defaults to `false`.",
      "OTP switch: `whatsapp_otp_enabled` (`true` by default).",
      "Thinking: `voice_session_thinking` defaults to `low`.",
      "Ack mode: `whatsapp_ack_mode` (default `text`).",
      "Matching thinking: `voice_session_thinking` defaults to `minimal`.",
      "Matching ack mode: `whatsapp_ack_mode` (`reaction` by default).",
      "Two keys on one line: `voice_session_thinking` defaults to `minimal`, while `whatsapp_ack_mode` defaults to `text`.",
    ].join("\n");

    const mismatches = findSettingDefaultMismatches("docs/systems/example.md", doc, registry);
    expect(mismatches.map((m) => [m.line, m.key, m.claimed, m.registryDefault])).toEqual([
      [1, "understanding_auto_save", "false", "true"],
      [2, "whatsapp_otp_enabled", "true", "false"],
      [3, "voice_session_thinking", "low", "minimal"],
      [4, "whatsapp_ack_mode", "text", "reaction"],
      [7, "whatsapp_ack_mode", "text", "reaction"],
    ]);
  });

  it("parses plan-feature, plan-number, and PLAN_IDS.map defaults", () => {
    const root = tempRoot({
      "contracts/plan-features.ts": `
        export const PLAN_IDS = ["free", "pro", "ultra"] as const;
        export const PLAN_FEATURE_DEFAULTS = {
          ads: { free: true, pro: false, ultra: false },
          receipts: { free: false, pro: true, ultra: true },
        };
        export const PLAN_NUMBER_DEFAULTS = {
          capture_monthly_limit: { free: 50, pro: 0, ultra: 0 },
          whatsapp_daily_messages: { free: 15, pro: 100, ultra: 200 },
        } as const;
      `,
      "api/lib/system-settings-registry.ts": `
        export const SETTINGS = [
          ...PLAN_IDS.map((plan) => ({
            key: \`chatbot_enabled_\${plan}\`,
            default: "true",
          })),
        ];
      `,
      "docs/systems/billing.md": [
        "Ads on free: `feature_ads_free` defaults to `false`.",
        "Pro receipts: `feature_receipts_pro` defaults to `true`.",
        "Free capture cap: `capture_monthly_limit_free` (default 100).",
        "Free WhatsApp messages: `whatsapp_daily_messages_free` (15 by default).",
        "Chatbot switch: `chatbot_enabled_pro` defaults to `false`.",
      ].join("\n"),
    });

    expect(checkSettingDefaults(root)).toEqual([
      'docs/systems/billing.md:1: `feature_ads_free` states default "false", registry has "true"',
      'docs/systems/billing.md:3: `capture_monthly_limit_free` states default "100", registry has "50"',
      'docs/systems/billing.md:5: `chatbot_enabled_pro` states default "false", registry has "true"',
    ]);
  });

  it("supports Arabic suffix/colon/هو/comma-number syntax and English mid-phrase defaults", () => {
    const doc = [
      "`password_reset_wait_hours` (12 افتراضيًا).",
      "`password_reset_wait_hours` (12 ساعة افتراضياً).",
      "`whatsapp_otp_daily_global_cap` الافتراضي: 2,000.",
      "`whatsapp_otp_daily_global_cap` الافتراضي هو 2,000.",
      "`whatsapp_otp_daily_global_cap`، 2,000 افتراضياً.",
      "`whatsapp_otp_enabled` الافتراضي: `true`.",
      "`whatsapp_otp_daily_global_cap` الافتراضي: 1,000.",
      "`password_reset_wait_hours` (24 ساعة افتراضيًا).",
      "`password_reset_wait_hours` delays new passwords (default 12).",
      "`whatsapp_otp_daily_global_cap` caps codes per day, 500 by default.",
      "`password_reset_wait_hours` delays new passwords (default 24).",
      "`whatsapp_otp_daily_global_cap` caps codes per day, 1,000 by default.",
    ].join("\n");

    const mismatches = findSettingDefaultMismatches("docs/ar/systems/example.md", doc, registry);
    expect(mismatches.map((m) => [m.line, m.key, m.claimed, m.registryDefault])).toEqual([
      [1, "password_reset_wait_hours", "12", "24"],
      [2, "password_reset_wait_hours", "12", "24"],
      [3, "whatsapp_otp_daily_global_cap", "2000", "1000"],
      [4, "whatsapp_otp_daily_global_cap", "2000", "1000"],
      [5, "whatsapp_otp_daily_global_cap", "2000", "1000"],
      [6, "whatsapp_otp_enabled", "true", "false"],
      [9, "password_reset_wait_hours", "12", "24"],
      [10, "whatsapp_otp_daily_global_cap", "500", "1000"],
    ]);
  });

  it("checks assignments only when default/افتراض immediately modifies the assignment", () => {
    const contrast = [
      "By default phone OTP is off; admins turn it on with whatsapp_otp_enabled=true.",
      "By default phone OTP is off; admins turn it on with `whatsapp_otp_enabled=true`.",
      "By default phone OTP is off; admins turn it on with `whatsapp_otp_enabled` = `true`.",
      "الافتراضي أن التحقق مقفول؛ الأدمن يفعّله عبر whatsapp_otp_enabled=true.",
    ].join("\n");
    expect(findSettingDefaultMismatches("docs/systems/example.md", contrast, registry)).toEqual([]);

    const directAssignments = [
      "Defaults to `whatsapp_otp_enabled=true`.",
      "Runs with `understanding_auto_save=false` by default.",
      "Starts with whatsapp_ack_mode=text by default.",
      "الإعداد الافتراضي هو `whatsapp_otp_enabled=true`.",
      "الإعداد `understanding_auto_save` = `false` افتراضياً.",
    ].join("\n");

    const mismatches = findSettingDefaultMismatches("docs/systems/example.md", directAssignments, registry);
    expect(mismatches.map((m) => [m.line, m.key, m.claimed, m.registryDefault])).toEqual([
      [1, "whatsapp_otp_enabled", "true", "false"],
      [2, "understanding_auto_save", "false", "true"],
      [3, "whatsapp_ack_mode", "text", "reaction"],
      [4, "whatsapp_otp_enabled", "true", "false"],
      [5, "understanding_auto_save", "false", "true"],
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
