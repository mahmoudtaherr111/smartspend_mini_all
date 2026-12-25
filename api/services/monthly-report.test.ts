import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

vi.mock("../lib/ai-gateway", async (load) => ({ ...(await load<typeof import("../lib/ai-gateway")>()), resolveAdminRoutes: async () => ({ preferred: null, routes: [] }) }));
import { REPORT_DEADLINE_MS, reportInstructions, reportRoutes } from "./monthly-report";

it("answers before the proxy in front of the server gives up", () => {
  const general = readFileSync("docker/nginx/templates/default.conf.template", "utf8").split("location / {")[1];
  const proxySeconds = Number(/proxy_read_timeout (\d+)s/.exec(general)?.[1]);
  expect(REPORT_DEADLINE_MS / 1_000 + 10).toBeLessThanOrEqual(proxySeconds);
});

it("uses the Gemini key the console chose for reports, and the other one when that is empty", async () => {
  const keys = { ai_api_key: "first", ai_api_key_2: "second", report_model_free: "gemini-3.5-flash" };
  const keyOf = async (settings: Record<string, string>, plan: "free" | "ultra" = "free") => (await reportRoutes(plan, settings))[0]?.apiKey;
  expect(await keyOf(keys)).toBe("first");
  expect(await keyOf({ ...keys, report_key_slot_free: "key2" })).toBe("second");
  expect(await keyOf({ ...keys, report_key_slot_free: "key2", ai_api_key_2: "" })).toBe("first");
  expect(await keyOf({ ...keys, ai_api_key: "YOUR_GEMINI_API_KEY" })).toBe("second");
  expect(await keyOf({ ...keys, report_key_slot_pro: "key2" }, "ultra")).toBe("second");
});

describe("the monthly report's instructions", () => {
  it("keep the console's voice, focus, shape and extra instructions", () => {
    const text = reportInstructions(
      { ai_system_prompt: "انت خبير هادي.", ai_focus: "tips", ai_report_structure_override: "فقرة واحدة.", ai_advanced_instructions: "- اختم بسؤال." }, 130, "ar");
    for (const part of ["انت خبير هادي.", "ركّز على الخطوات", "فقرة واحدة.", "- اختم بسؤال.", "130 كلمة"]) expect(text).toContain(part);
  });

  it("allow no figure of the model's own, and ask an English app for English", () => {
    expect(reportInstructions({}, 200, "ar")).toContain("ماتحسبش رقم ولا نسبة");
    expect(reportInstructions({}, 200, "ar")).not.toContain("[LANGUAGE: ENGLISH]");
    expect(reportInstructions({}, 200, "en")).toContain("[LANGUAGE: ENGLISH]");
  });
});
