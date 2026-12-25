import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REPORT_DEADLINE_MS, reportInstructions } from "./monthly-report";

it("answers before the proxy in front of the server gives up", () => {
  const general = readFileSync("docker/nginx/templates/default.conf.template", "utf8").split("location / {")[1];
  const proxySeconds = Number(/proxy_read_timeout (\d+)s/.exec(general)?.[1]);
  expect(REPORT_DEADLINE_MS / 1_000 + 10).toBeLessThanOrEqual(proxySeconds);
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
