import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rows: [] as unknown[], first: "2026-11-22" as string | null }));

vi.mock("../finance-semantic-layer/resolvers", async (actual) => ({
  ...(await actual<typeof import("../finance-semantic-layer/resolvers")>()),
  loadRowsForPeriod: vi.fn(async () => state.rows),
  brandLookup: vi.fn(async () => ({ version: "none", slug: null, names: () => false })),
}));
vi.mock("../finance-semantic-layer/money-picture", async (actual) => ({
  ...(await actual<typeof import("../finance-semantic-layer/money-picture")>()),
  firstRecordedDay: vi.fn(async () => state.first),
}));

import { loadRowsForPeriod } from "../finance-semantic-layer/resolvers";
import { DraftBook } from "../voice/brain/drafts";
import { FactLedger } from "../voice/brain/facts";
import type { ToolContext } from "../voice/brain/tools/types";
import { exploreEntriesTool } from "./explore-entries";

const row = (id: number, amount: number, at: string, description: string, category = "أكل وشرب") => ({
  id, type: "expense", amount: amount.toFixed(2), category, subCategory: null, description,
  rawText: null, placeHint: null, contactId: null, movementKind: null, movement: null, date: new Date(at),
});

let ctx: ToolContext;
const run = (args: Record<string, unknown>) => exploreEntriesTool.run(args, ctx);

beforeEach(() => {
  state.first = "2026-11-22";
  state.rows = [
    row(1, 3162, "2026-12-17T10:00:00Z", "South Cairo Electricity", "فواتير"),
    row(2, 2396.8, "2026-12-17T12:00:00Z", "روح الشام"),
    row(3, 1600, "2026-12-22T09:00:00Z", "لحمة"),
  ];
  ctx = {
    identity: { callId: "vc_explore00000000", userId: 7, userType: "local", plan: "pro", role: "user" },
    channel: "chat",
    ledger: new FactLedger(),
    drafts: new DraftBook(),
    app: {} as ToolContext["app"],
    signal: new AbortController().signal,
    now: () => new Date("2026-12-22T10:00:00Z"),
    salaryDay: async () => 6,
    openClarifications: [],
  };
});

describe("explore_entries", () => {
  it("answers the biggest entries with a ref for each, and a card", async () => {
    const { response, card } = await run({ measure: "largest", limit: 2 });
    expect(response).toEqual({
      ok: true,
      period: "من يوم المرتب",
      facts: [
        { ref: "f1", label: "South Cairo Electricity", value: 3162, date: "2026-12-17", category: "فواتير" },
        { ref: "f2", label: "روح الشام", value: 2396.8, date: "2026-12-17", category: "أكل وشرب" },
      ],
    });
    expect(ctx.ledger.byRef("f1")).toMatchObject({ value: 3162, unit: "EGP", source: "ledger", metric: "spending", period: "من يوم المرتب" });
    expect(card).toMatchObject({ kind: "fact", title: "أكبر العمليات", items: [{ value: 3162, unit: "EGP" }, { value: 2396.8, unit: "EGP" }] });
  });

  it("gives the average with its sum, count and a day, and the count with its sum and average", async () => {
    const average = await run({ measure: "average" });
    expect(average.response.facts).toMatchObject([
      { label: "متوسط المرة", value: 2386.27 },
      { label: "الإجمالي", value: 7158.8 },
      { label: "العدد", value: 3, unit: "count" },
      // 17 days of the cycle that began on 6 December.
      { label: "متوسط اليوم", value: 421.11, unit: "EGP/day" },
    ]);
    const count = await run({ measure: "count" });
    expect((count.response.facts as Array<{ label: string }>).map((fact) => fact.label)).toEqual(["العدد", "الإجمالي", "متوسط المرة"]);
    expect(count.card).toMatchObject({ title: "عدد المرات", items: [{ value: 3, unit: "times" }, { unit: "EGP" }, { unit: "EGP" }] });
  });

  it("draws groups as a chart, with a ref for each count", async () => {
    const outcome = await run({ measure: "sum", group_by: "category" });
    expect(outcome.card).toBeUndefined();
    expect(outcome.block).toEqual({
      kind: "chart",
      chart: "bar",
      title: "المصروف حسب التصنيف",
      points: [{ label: "أكل وشرب", value: 3996.8 }, { label: "فواتير", value: 3162 }],
      unit: "EGP",
      period: "من يوم المرتب",
    });
    const facts = outcome.response.facts as Array<{ ref: string; label: string; count_ref?: string }>;
    expect(outcome.response.highest).toBe(facts[2].ref);
    expect(ctx.ledger.byRef(facts[2].count_ref!)).toMatchObject({ value: 2, unit: "count" });
  });

  it("reads all time from the first record", async () => {
    const { response } = await run({ measure: "sum", period: "all" });
    expect(response).toMatchObject({ period: "من أول ما بدأت تسجّل، 22 نوفمبر" });
    expect(response.coverage).toBeUndefined();
    const input = vi.mocked(loadRowsForPeriod).mock.calls.at(-1)![1];
    expect(input.startDate.toISOString()).toBe("2026-11-21T22:00:00.000Z");
  });

  it("says nothing is recorded, since which day, and that it is not proof of no spending", async () => {
    const { response, card } = await run({ measure: "count", search: "كارفور", period: "all" });
    expect(response).toMatchObject({ ok: true, empty: true, facts: [] });
    expect(response.coverage).toContain("من أول ما بدأت تسجّل، 22 نوفمبر");
    expect(response.coverage).toContain("ماتسجلش");
    expect(card).toBeUndefined();
  });

  it("says when the period began before the first record", async () => {
    const { response } = await run({ measure: "sum", period: "this_year" });
    expect(response.coverage).toContain("التسجيل بدأ 22 نوفمبر");
  });

  it("refuses a custom period without its days", async () => {
    const { response } = await run({ measure: "sum", period: "custom" });
    expect(response).toMatchObject({ ok: false, error: "invalid_period", field: "from" });
  });
});
