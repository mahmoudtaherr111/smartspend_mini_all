import { describe, expect, it } from "vitest";
import { AGENT_TOOLS } from "../../../agent/turn";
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
  it("give every field a type across both VOICE_TOOLS and AGENT_TOOLS", () => {
    const missingVoice = TOOLS.flatMap((tool) => untyped(tool.declaration.parameters as Record<string, unknown>, tool.declaration.name));
    const missingAgent = AGENT_TOOLS.flatMap((tool) => untyped(tool.declaration.parameters as Record<string, unknown>, tool.declaration.name));
    expect(missingVoice).toEqual([]);
    expect(missingAgent).toEqual([]);
  });

  it("stay small, because they are billed again on every turn", () => {
    const voiceChars = TOOLS.reduce((sum, tool) => sum + JSON.stringify(tool.declaration).length, 0);
    const agentChars = AGENT_TOOLS.reduce((sum, tool) => sum + JSON.stringify(tool.declaration).length, 0);
    expect(voiceChars).toBeLessThan(8_500);
    // amend_receipt (about 600 characters) keeps a correction from saving an entry twice (2026-12-17).
    // explore_entries (about 1,250) answers any question about the entries themselves (2026-12-22).
    expect(agentChars).toBeLessThan(10_200);
    // Text channels omit voice-only schema fields (memory:answer and analyze:audio_context).
    const memoryAgent = AGENT_TOOLS.find((t) => t.declaration.name === "memory")!.declaration;
    expect(JSON.stringify(memoryAgent)).not.toContain('"answer"');
    const analyzeAgent = AGENT_TOOLS.find((t) => t.declaration.name === "analyze")!.declaration;
    expect(JSON.stringify(analyzeAgent)).not.toContain('"audio_context"');
  });
});
