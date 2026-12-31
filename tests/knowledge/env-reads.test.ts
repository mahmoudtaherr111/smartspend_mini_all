import { describe, expect, it } from "vitest";
import { ALLOWED_DIRECT_ENV_READS, directEnvReadViolations } from "../../scripts/knowledge/env-reads";

describe("direct process.env reads (golden rule 8)", () => {
  it("flags direct reads of variables even when declared in api/lib/env.ts", () => {
    const text = [
      "export function demo() {",
      "  const a = process.env.JWT_SECRET;",
      '  const b = process.env["GEMINI_API_KEY"];',
      "  const { TURNSTILE_SECRET_KEY: turnstile } = process.env;",
      "  const c = process.env.BRAND_NEW_PROBE_VAR;",
      "  return [a, b, turnstile, c];",
      "}",
    ].join("\n");

    expect(directEnvReadViolations("api/services/probe.ts", text)).toEqual([
      "api/services/probe.ts:2: process.env.JWT_SECRET",
      "api/services/probe.ts:3: process.env.GEMINI_API_KEY",
      "api/services/probe.ts:4: process.env.TURNSTILE_SECRET_KEY",
      "api/services/probe.ts:5: process.env.BRAND_NEW_PROBE_VAR",
    ]);
  });

  it("ignores comments, JSDoc, string literals, and api/lib/env.ts itself", () => {
    const text = [
      "/**",
      " * @param value from process.env.JWT_SECRET",
      " */",
      "// never read process.env.GEMINI_API_KEY directly",
      'const label = "process.env.JWT_SECRET";',
      "export const ok = label;",
    ].join("\n");

    expect(directEnvReadViolations("api/services/probe.ts", text)).toEqual([]);
    expect(directEnvReadViolations("api/lib/env.ts", "export const x = process.env.JWT_SECRET;")).toEqual([]);
  });

  it("allows frozen legacy exceptions only for the exact file and variable pair", () => {
    expect(
      directEnvReadViolations("api/chat-router.ts", "const prod = process.env.NODE_ENV;", {
        allowedByFile: ALLOWED_DIRECT_ENV_READS,
      }),
    ).toEqual([]);

    expect(
      directEnvReadViolations("api/chat-router.ts", "const key = process.env.GEMINI_API_KEY;", {
        allowedByFile: ALLOWED_DIRECT_ENV_READS,
      }),
    ).toEqual(["api/chat-router.ts:1: process.env.GEMINI_API_KEY"]);
  });

  it("respects unvalidatedEnv entries passed by the architecture rule", () => {
    expect(
      directEnvReadViolations("api/services/storage/s3-driver.ts", "const b = process.env.R2_BUCKET_NAME;", {
        unvalidatedEnv: ["R2_BUCKET_NAME"],
      }),
    ).toEqual([]);
  });
});
