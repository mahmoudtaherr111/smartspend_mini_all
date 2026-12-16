import { describe, expect, it, vi } from "vitest";

vi.mock("../queries/connection", () => ({ getDb: () => ({}) }));
vi.mock("../lib/settings-cache", () => ({ getSystemSettings: async () => ({}) }));

import { recentAnniversary } from "./yearly-report-job";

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
});
