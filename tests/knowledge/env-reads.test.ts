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

  it("flags wrapped, bracketed, and globalThis/global process.env accesses", () => {
    const text = [
      "export function demo() {",
      '  const a = process["env"].JWT_SECRET;',
      '  const b = process["env"]["GEMINI_API_KEY"];',
      "  const c = globalThis.process.env.REDIS_URL;",
      '  const d = global.process["env"].DATABASE_URL;',
      '  const e = globalThis["process"]["env"]["SENTRY_DSN"];',
      "  const f = ((process.env as Record<string, string>)!).API_SECRET;",
      "  const g = (<Record<string, string>>process.env).LEGACY_CAST;",
      "  const h = (process.env satisfies Record<string, string | undefined>).SATISFIES_VAR;",
      "  return [a, b, c, d, e, f, g, h];",
      "}",
    ].join("\n");

    expect(directEnvReadViolations("api/services/probe.ts", text)).toEqual([
      "api/services/probe.ts:2: process.env.JWT_SECRET",
      "api/services/probe.ts:3: process.env.GEMINI_API_KEY",
      "api/services/probe.ts:4: process.env.REDIS_URL",
      "api/services/probe.ts:5: process.env.DATABASE_URL",
      "api/services/probe.ts:6: process.env.SENTRY_DSN",
      "api/services/probe.ts:7: process.env.API_SECRET",
      "api/services/probe.ts:8: process.env.LEGACY_CAST",
      "api/services/probe.ts:9: process.env.SATISFIES_VAR",
    ]);
  });

  it("flags computed string destructuring and destructuring assignments", () => {
    const text = [
      "export function demo(dynKey: string) {",
      '  const { ["JWT_SECRET"]: jwt, [`GEMINI_API_KEY`]: gemini, [dynKey]: dyn } = process.env;',
      "  let REDIS_URL: string | undefined;",
      "  let turnstile: string | undefined;",
      "  let sentry: string | undefined;",
      "  ({ REDIS_URL, TURNSTILE_SECRET_KEY: turnstile, ['SENTRY_DSN']: sentry } = globalThis.process.env);",
      "  return [jwt, gemini, dyn, REDIS_URL, turnstile, sentry];",
      "}",
    ].join("\n");

    expect(directEnvReadViolations("api/services/probe.ts", text)).toEqual([
      "api/services/probe.ts:2: process.env.JWT_SECRET",
      "api/services/probe.ts:2: process.env.GEMINI_API_KEY",
      "api/services/probe.ts:2: process.env[dynamic]",
      "api/services/probe.ts:6: process.env.REDIS_URL",
      "api/services/probe.ts:6: process.env.TURNSTILE_SECRET_KEY",
      "api/services/probe.ts:6: process.env.SENTRY_DSN",
    ]);
  });

  it("flags dynamic element access and bare process.env aliases or pass-throughs", () => {
    const text = [
      "export function demo(key: string, fn: (e: NodeJS.ProcessEnv) => void) {",
      "  const a = process.env[key];",
      "  const envAlias = process.env;",
      "  fn(globalThis.process.env);",
      "  const { ...rest } = process.env;",
      "  return [a, envAlias, rest];",
      "}",
    ].join("\n");

    expect(directEnvReadViolations("api/services/probe.ts", text)).toEqual([
      "api/services/probe.ts:2: process.env[dynamic]",
      "api/services/probe.ts:3: process.env",
      "api/services/probe.ts:4: process.env",
      "api/services/probe.ts:5: process.env",
    ]);
  });

  it("ignores comments, JSDoc, string literals, and api/lib/env.ts itself", () => {
    const text = [
      "/**",
      " * @param value from process.env.JWT_SECRET",
      " */",
      "// never read process.env.GEMINI_API_KEY directly",
      'const label = "process.env.JWT_SECRET";',
      "export type EnvType = typeof process.env;",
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
