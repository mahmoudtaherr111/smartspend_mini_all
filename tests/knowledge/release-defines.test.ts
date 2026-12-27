// The Android and iOS release builds give the app the same public build settings. The Android release once passed
// only the environment and a fixed API address, so its store build had no Google button and a production server
// refused to send it WhatsApp codes (no Turnstile site key), while the iOS build had both.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const WORKFLOWS = {
  android: ".github/workflows/android-release.yml",
  ios: ".github/workflows/ios-release.yml",
} as const;

// Read by the app only on iOS (`google_identity.dart` passes it as the client id there and nowhere else).
const IOS_ONLY = new Set(["GOOGLE_IOS_CLIENT_ID"]);

const STEP = "Build dart-define flags file";

function stepOf(workflow: string, name: string): string {
  const lines = readFileSync(workflow, "utf8").split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`);
  if (start < 0) throw new Error(`${workflow} has no step "${name}"`);
  const indent = lines[start].indexOf("-");
  const end = lines.findIndex(
    (line, index) =>
      index > start && line.indexOf("- ") === indent && line.trim().startsWith("- "),
  );
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

/** Every key the step writes into the defines file: the fixed ones and the optional ones read from the environment. */
function defineKeys(workflow: string): { all: Set<string>; optional: string[]; step: string } {
  const step = stepOf(workflow, STEP);
  const fixed = [...step.matchAll(/^\s*"([A-Z][A-Z0-9_]+)":/gm)].map((match) => match[1]);
  const loop = step.match(/for key in \(([^)]*)\)/);
  const optional = loop ? [...loop[1].matchAll(/"([A-Z][A-Z0-9_]+)"/g)].map((match) => match[1]) : [];
  return { all: new Set([...fixed, ...optional]), optional, step };
}

function dartSources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return dartSources(path);
    return path.endsWith(".dart") ? [path] : [];
  });
}

describe("release dart-defines", () => {
  const android = defineKeys(WORKFLOWS.android);
  const ios = defineKeys(WORKFLOWS.ios);

  it("are the same keys on Android and iOS, apart from the iOS client id", () => {
    const iosShared = [...ios.all].filter((key) => !IOS_ONLY.has(key)).sort();
    expect([...android.all].sort()).toEqual(iosShared);
  });

  it("cover every define the app reads", () => {
    const read = new Set(
      dartSources("mobile/app/lib").flatMap((file) =>
        [...readFileSync(file, "utf8").matchAll(/String\.fromEnvironment\(\s*'([A-Z][A-Z0-9_]+)'/g)].map(
          (match) => match[1],
        ),
      ),
    );
    expect(read.size).toBeGreaterThan(0);
    for (const key of read) {
      expect(ios.all, `ios-release.yml does not pass ${key}`).toContain(key);
      if (!IOS_ONLY.has(key)) expect(android.all, `android-release.yml does not pass ${key}`).toContain(key);
    }
  });

  it("come from repository variables, never secrets (mobile rule 9)", () => {
    for (const { optional, step } of [android, ios]) {
      expect(step).not.toMatch(/secrets\./);
      for (const key of optional) expect(step).toContain(`${key}: \${{ vars.${key} }}`);
    }
  });

  it("keeps mobile/app/config/*.json* keys aligned with what the app reads", () => {
    const read = new Set(
      dartSources("mobile/app/lib").flatMap((file) =>
        [...readFileSync(file, "utf8").matchAll(/String\.fromEnvironment\(\s*'([A-Z][A-Z0-9_]+)'/g)].map(
          (match) => match[1],
        ),
      ),
    );
    const prodExample = JSON.parse(readFileSync("mobile/app/config/production.json.example", "utf8")) as Record<string, unknown>;
    const devConfig = JSON.parse(readFileSync("mobile/app/config/development.json", "utf8")) as Record<string, unknown>;

    const extraInProd = Object.keys(prodExample).filter((key) => !read.has(key));
    const missingInProd = [...read].filter((key) => !(key in prodExample));
    const extraInDev = Object.keys(devConfig).filter((key) => !read.has(key));

    expect(extraInProd, "production.json.example has keys nothing in mobile/app/lib reads").toEqual([]);
    expect(missingInProd, "production.json.example is missing keys mobile/app/lib reads").toEqual([]);
    expect(extraInDev, "development.json has keys nothing in mobile/app/lib reads").toEqual([]);
  });

  it("reach every release build through the defines file", () => {
    for (const workflow of Object.values(WORKFLOWS)) {
      const text = readFileSync(workflow, "utf8");
      const builds = [...text.matchAll(/flutter build(?:[^\n]*\\\r?\n)*[^\n]*/g)].map((match) => match[0]);
      expect(builds.length, workflow).toBeGreaterThan(0);
      for (const build of builds) {
        expect(build, workflow).toContain('--dart-define-from-file="$RUNNER_TEMP/dart-defines.json"');
        expect(build, workflow).not.toMatch(/--dart-define=/);
      }
    }
  });
});
