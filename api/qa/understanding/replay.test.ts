import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { loadBaseline, loadReplies, promptFingerprints, readRecorded, replay } from "./replay";
import { loadSet } from "./set";

const recorded = loadReplies();
const set = loadSet(join(resolve(import.meta.dirname, "../../.."), recorded.set));
const baseline = loadBaseline();
/** Of the readings saved without asking, the share that may be wrong or should have been asked about. */
const MAX_WRONG_SHARE = 0.04;

describe("what the app makes of a real model's answers", () => {
  it("gives every sentence the outcome and the ledger rows of the baseline", async () => {
    const now = await replay(set, recorded);
    expect(now.cases, "review the difference, then: npm run eval:understand:replay -- --freeze").toEqual(baseline.cases);
    expect(now.totals).toEqual(baseline.totals);
  });

  it("saves almost nothing wrong without asking", () => {
    const { cases, saved, wronglySaved } = baseline.totals;
    expect(cases).toBeGreaterThanOrEqual(140);
    expect(saved).toBeGreaterThanOrEqual(cases * 0.7);
    expect(wronglySaved / saved).toBeLessThanOrEqual(MAX_WRONG_SHARE);
  });

  it("sends the instructions the baseline was frozen with", async () => {
    const now = await promptFingerprints();
    const frozen = baseline.prompt;
    if (now.version === frozen.version) {
      expect(now, "the instructions changed: bump PROMPT_VERSION in api/lib/understanding/prompt.ts and measure them with npm run eval:understand").toEqual(frozen);
    } else {
      expect(now, "new instructions: measure them with npm run eval:understand, then npm run eval:understand:replay -- --from <run folder>").toEqual(frozen);
    }
  });
});

describe("a model that answers wrongly", () => {
  type Reply = { e: Array<Record<string, unknown>> };
  const saved = set.cases.filter((item) => baseline.cases[item.id]?.startsWith("save"));
  const broken = async (change: (reply: Reply) => Reply) => {
    const outcomes = await Promise.all(saved.map(async (item) => {
      const answer = recorded.replies[item.id];
      const { understanding } = await readRecorded(item, { ...answer, reply: change(structuredClone(answer.reply) as Reply) });
      return understanding.outcome === "save" ? item.id : null;
    }));
    return outcomes.filter(Boolean);
  };

  it("never saves an entry it counted twice", async () => {
    expect(await broken((reply) => ({ ...reply, e: [...reply.e, reply.e[0]] }))).toEqual([]);
  });
  it("never saves an amount nobody said", async () => {
    expect(await broken((reply) => ({ ...reply, e: reply.e.map((event) => ({ ...event, a: Number(event.a) + 1 })) }))).toEqual([]);
  });
  it("never saves words nobody said", async () => {
    expect(await broken((reply) => ({ ...reply, e: reply.e.map((event) => ({ ...event, q: "كلام ماتقالش خالص هنا" })) }))).toEqual([]);
  });
  it("never saves an entry under a category that does not exist", async () => {
    expect(await broken((reply) => ({ ...reply, e: reply.e.map((event) => ({ ...event, c: "nowhere" })) }))).toEqual([]);
  });
});
