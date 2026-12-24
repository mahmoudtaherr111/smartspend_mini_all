import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * What a row of `expenses` is lives in columns only the ledger writer fills (decision 0095). Both halves are held here:
 * no other server file changes the table, and no query reads the row's JSON to filter, order or add up.
 */
const ROOT = resolve(__dirname, "..");
const sources = (dir: string): string[] => readdirSync(dir).flatMap((name) => {
  const path = join(dir, name);
  return statSync(path).isDirectory() ? sources(path) : /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
});
const files = sources(join(ROOT, "api")).map((path) => ({ name: relative(ROOT, path).replaceAll("\\", "/"), code: readFileSync(path, "utf8") }));

/** The person's whole account is deleted at once, and the seed fills a test account on a developer's machine. */
const OTHER_WRITERS = ["api/services/user-purge-service.ts", "api/qa/ai-center-qa-seed.ts"];

describe("one writer for the ledger", () => {
  it("adds, changes and removes rows of `expenses` in the ledger writer only", () => {
    const writes = /\.(?:insert|update|delete)\(\s*(?:schema\.)?expenses\s*\)|(?:INSERT\s+(?:IGNORE\s+)?INTO|UPDATE|DELETE\s+FROM)\s+(?:`?expenses`?\b|\$\{expenses\})/i;
    expect(files.filter(({ code }) => writes.test(code)).map(({ name }) => name).sort()).toEqual(["api/services/ledger-writer.ts", ...OTHER_WRITERS].sort());
  });

  it("reads no JSON of `expenses` inside a query", () => {
    const readsJson = /JSON_\w+\([^)]*\$\{expenses\.parsedMetadata\}|\$\{expenses\.parsedMetadata\}\s*->|JSON_\w+\([^)]*parsed_metadata/i;
    expect(files.filter(({ code }) => readsJson.test(code)).map(({ name }) => name)).toEqual([]);
  });
});
