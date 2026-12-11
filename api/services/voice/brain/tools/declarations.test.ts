import { describe, expect, it } from "vitest";
import { VOICE_TOOLS } from "../index";

const TOOLS = VOICE_TOOLS;

/** Paths of schema nodes without a type; Google's Live API refuses the whole session for one of them. */
function untyped(schema: Record<string, unknown>, path: string): string[] {
  const found = typeof schema.type === "string" ? [] : [path];
  const properties = (schema.properties ?? {}) as Record<string, Record<string, unknown>>;
  for (const [name, child] of Object.entries(properties)) found.push(...untyped(child, `${path}.${name}`));
  if (schema.items && typeof schema.items === "object") found.push(...untyped(schema.items as Record<string, unknown>, `${path}[]`));
  return found;
}

describe("the call's tool declarations", () => {
  it("give every field a type", () => {
    const missing = TOOLS.flatMap((tool) => untyped(tool.declaration.parameters as Record<string, unknown>, tool.declaration.name));
    expect(missing).toEqual([]);
  });

  it("stay small, because they are billed again on every turn", () => {
    const chars = TOOLS.reduce((sum, tool) => sum + JSON.stringify(tool.declaration).length, 0);
    // Ten tools since the analyst and the full advisor reads (v3); billed every turn. Raised from 9,300 (2026-12-11)
    // for the ids and keys change_draft needs to make a goal, budget or wallet at all (about 60 tokens a turn); the
    // owner puts the call's accuracy above its cost.
    expect(chars).toBeLessThan(9_500);
  });
});
