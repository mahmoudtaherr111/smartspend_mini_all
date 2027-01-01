import fs from "node:fs";
import { describe, expect, it } from "vitest";

describe(".env.example matches api/lib/env.ts", () => {
  it("documents every variable declared in the server environment schema", () => {
    const envSource = fs.readFileSync("api/lib/env.ts", "utf8");
    const template = fs.readFileSync(".env.example", "utf8");
    const block = /const envSchema = z\.object\(\{([\s\S]*?)\n\}\);/.exec(envSource);
    expect(block, "could not locate envSchema in api/lib/env.ts").not.toBeNull();

    const declared = [...block![1].matchAll(/^\s*([A-Z0-9_]+)\s*:/gm)].map((m) => m[1]);
    expect(declared.length).toBeGreaterThan(20);

    const missing = declared.filter((key) => !new RegExp(`^(?:#\\s*)?${key}=`, "m").test(template));
    expect(missing).toEqual([]);
  });
});
