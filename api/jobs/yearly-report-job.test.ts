import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  settings: {} as Record<string, string>,
  consented: [] as Array<{ userId: number; userType: string; waNumber: string | null }>,
  throwOnSelect: false,
}));

vi.mock("../queries/connection", () => ({
  getDb: () => {
    let calls = 0;
    return {
      select: () => {
        calls += 1;
        const call = calls;
        const chain: Record<string, unknown> = {};
        for (const step of ["from", "where", "limit"]) {
          chain[step] = () => {
            if (call > 1 && state.throwOnSelect) throw new Error("simulated db failure");
            return chain;
          };
        }
        chain.then = (resolve: (value: unknown) => unknown) => resolve(call === 1 ? state.consented : []);
        return chain;
      },
    };
  },
}));
vi.mock("../lib/settings-cache", () => ({ getSystemSettings: async () => state.settings }));

import { excessiveJobFailure } from "../services/scheduler-lock";
import { recentAnniversary, runYearlyReportJob } from "./yearly-report-job";

describe("a year of a paid plan", () => {
  const since = new Date("2025-12-10T09:00:00Z");

  it("is due on the anniversary and the two days after it", () => {
    expect(recentAnniversary(since, new Date("2026-12-10T10:00:00Z"))?.toISOString()).toBe("2026-12-10T09:00:00.000Z");
    expect(recentAnniversary(since, new Date("2026-12-12T20:00:00Z"))).not.toBeNull();
  });

  it("is not due before the year is up, nor long after it", () => {
    expect(recentAnniversary(since, new Date("2026-12-09T10:00:00Z"))).toBeNull();
    expect(recentAnniversary(since, new Date("2026-12-20T10:00:00Z"))).toBeNull();
  });

  it("comes again on every later anniversary", () => {
    expect(recentAnniversary(since, new Date("2027-12-11T10:00:00Z"))?.toISOString()).toBe("2027-12-10T09:00:00.000Z");
  });

  it("tracks and returns per-user failures so the scheduler flags failed runs", async () => {
    state.settings = { feature_whatsapp_report_pro: "true", whatsapp_report_hour: "10" };
    state.consented = [{ userId: 77, userType: "local", waNumber: "201000000077" }];
    state.throwOnSelect = true;
    try {
      // 2026-12-10 11:00 Cairo (UTC+2 in winter) = 09:00Z
      const res = await runYearlyReportJob(new Date("2026-12-10T09:00:00Z"));
      expect(res).toEqual({ due: 0, queued: 0, failed: 1 });
      expect(excessiveJobFailure(res)).toEqual({ done: 0, failed: 1 });
    } finally {
      state.throwOnSelect = false;
      state.consented = [];
    }
  });
});
