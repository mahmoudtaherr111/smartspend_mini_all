import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * docs/guides/writing-app-messages.md: user-facing text is polite Egyptian Arabic. These
 * formal or technical phrases are rejected in the mobile app (`app_ar.arb`), the web app
 * (the admin console, for the owner, is exempt), and in user-facing server messages.
 * Prompts to models are not user-facing and are not checked.
 */
const BANNED = [/يرجى/, /تعذر/, /لقد\s/, /لديك/, /عفواً/, /Queue ال/];
const root = process.cwd();

/** Server files whose Arabic text is model instructions, QA scripts or admin-only copy. */
const SERVER_EXCLUDED = [
  /admin/i,
  /(^|[\\/])qa[\\/]/,
  /services[\\/]agent[\\/]instructions\.ts$/,
  /services[\\/]personas[\\/]index\.ts$/,
  /classification-prompt\.ts$/,
];

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

function offending(path: string, lines: string[], pick: (line: string) => boolean): string[] {
  return lines.flatMap((line, index) =>
    pick(line) && BANNED.some((pattern) => pattern.test(line))
      ? [`${relative(root, path)}:${index + 1}: ${line.trim().slice(0, 100)}`]
      : [],
  );
}

describe("the app's messages follow the writing guide", () => {
  it("uses no formal or technical phrasing in the mobile app", () => {
    const arbPath = join(root, "mobile/app/lib/src/l10n/app_ar.arb");
    const arb = JSON.parse(readFileSync(arbPath, "utf8")) as Record<string, unknown>;
    const found = Object.entries(arb)
      .filter(([key, value]) => !key.startsWith("@") && typeof value === "string")
      .filter(([, value]) => BANNED.some((pattern) => pattern.test(value as string)))
      .map(([key, value]) => `mobile/app/lib/src/l10n/app_ar.arb:${key}: ${String(value).slice(0, 100)}`);
    expect(found).toEqual([]);
  });

  it("uses no formal or technical phrasing in the web app", () => {
    const found = files(join(root, "src"))
      .flatMap((path) => offending(path, readFileSync(path, "utf8").split("\n"), (line) => !/^\s*(\/\/|\*)/.test(line)));
    expect(found).toEqual([]);
  });

  it("sends users no formal or technical error messages from the server", () => {
    const serverFiles = [...files(join(root, "api")), ...files(join(root, "contracts"))]
      .filter((path) => !SERVER_EXCLUDED.some((pattern) => pattern.test(relative(root, path))));
    const found = serverFiles.flatMap((path) =>
      offending(path, readFileSync(path, "utf8").split("\n"), (line) => !/^\s*(\/\/|\*|\/\*)/.test(line)),
    );
    expect(found).toEqual([]);
  });
});
