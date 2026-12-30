import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  dirtyAccounts: [] as Array<{ userId: number; userType: string }>,
  failUserIds: new Set<number>(),
}));

vi.mock("../services/rollup-reconciliation", () => ({
  reconcileRollupsForRange: vi.fn(async (userId: number) => {
    if (state.failUserIds.has(userId)) throw new Error("simulated failure");
    return { repairedDays: 0 };
  }),
}));

vi.mock("../queries/connection", () => {
  const chain = (rows: unknown[]) => {
    const query: Record<string, unknown> = {};
    for (const step of ["from", "where", "orderBy", "limit"]) {
      query[step] = () => query;
    }
    query.then = (resolve: (value: unknown) => unknown) => resolve(rows);
    return query;
  };
  let distinctCalls = 0;
  return {
    db: {
      selectDistinct: () => {
        distinctCalls += 1;
        return chain(distinctCalls === 1 ? state.dirtyAccounts : []);
      },
      select: (fields: Record<string, unknown>) => {
        if ("day" in fields) return chain([{ day: "2026-12-01" }]);
        return chain([]);
      },
      delete: () => ({ where: async () => undefined }),
    },
    __reset: () => {
      distinctCalls = 0;
    },
  };
});

import * as connection from "../queries/connection";
import { excessiveJobFailure } from "../services/scheduler-lock";
import { runRollupReconciliationJob } from "./rollup-reconciliation-job";

describe("rollup reconciliation failure accounting", () => {
  it("excludes failed accounts from usersProcessed so a 10% failure rate triggers JobPartialFailureError", async () => {
    (connection as unknown as { __reset: () => void }).__reset();
    state.dirtyAccounts = Array.from({ length: 10 }, (_, idx) => ({ userId: idx + 1, userType: "local" }));
    state.failUserIds = new Set([1]); // 1 of 10 fails = exact 10%

    const res = await runRollupReconciliationJob({ now: new Date("2026-12-10T02:00:00Z") });
    expect(res.usersProcessed).toBe(9);
    expect(res.failed).toBe(1);
    expect(excessiveJobFailure(res)).toEqual({ done: 9, failed: 1 });
  });
});
