import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  settings: {} as Record<string, string>,
  candidates: [] as Array<Record<string, unknown>>,
  locals: [] as Array<Record<string, unknown>>,
  reported: false,
  salaryDay: 1 as number | undefined,
  enqueue: vi.fn(async () => ({ enqueued: true })),
  inserted: [] as unknown[],
  onSelect: null as ((table: unknown) => unknown[] | undefined) | null,
}));

vi.mock("../lib/settings-cache", () => ({ getSystemSettings: async () => mocks.settings }));
vi.mock("../lib/whatsapp/outbox", () => ({ enqueueMessage: mocks.enqueue }));
vi.mock("../services/user-profile-service", () => ({ getSmartProfile: vi.fn(async () => ({ preferences: {}, basicInfo: {} })) }));
vi.mock("../services/finance-semantic-layer/category-matcher", () => ({ displayFinanceCategory: (name: string) => (name === "food" ? "الأكل" : name) }));
vi.mock("../services/finance-semantic-layer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/finance-semantic-layer")>();
  return {
    resolveFinancePeriod: actual.resolveFinancePeriod,
    getProfileSnapshot: vi.fn(async () => ({ salaryDay: mocks.salaryDay })),
    getFinanceSummary: vi.fn(async () => ({ totalExpense: 8450.4, totalIncome: 12000, dailyAverageExpense: 281.68 })),
    getFinanceBreakdown: vi.fn(async () => ({ items: [{ name: "food", amount: 3100, count: 40, percent: 37 }] })),
  };
});

/** A fake drizzle chain: selects read the scripted rows in order; inserts and updates are recorded. */
vi.mock("../queries/connection", () => {
  const chain = (rows: (table: unknown) => unknown[]) => {
    let fromTable: unknown;
    const query: Record<string, unknown> = {};
    query.from = (table: unknown) => {
      fromTable = table;
      return query;
    };
    for (const step of ["where", "orderBy"]) query[step] = () => query;
    query.limit = async () => rows(fromTable);
    query.then = (resolve: (value: unknown) => unknown) => resolve(rows(fromTable));
    return query;
  };
  let select = 0;
  return {
    getDb: () => ({
      select: () => {
        select += 1;
        // 1: consents, 2: local users, then per person: already reported?, existing row?
        const which = select;
        return chain((table) => {
          const custom = mocks.onSelect?.(table);
          if (custom !== undefined) return custom;
          if (which === 1) return mocks.candidates;
          if (which === 2) return mocks.locals;
          return which % 2 === 1 ? (mocks.reported ? [{ id: 1 }] : []) : [];
        });
      },
      insert: () => ({ values: async (row: unknown) => mocks.inserted.push(row) }),
      update: () => ({ set: () => ({ where: async () => undefined }) }),
    }),
    __reset: () => {
      select = 0;
    },
  };
});

import { localUsers, whatsappContacts } from "../../db/schema";
import * as connection from "../queries/connection";
import { cairoHour, closedCycle, cycleLabel, runMonthlyReportJob } from "./monthly-report-job";

/** 2026-12-01 10:30 in Cairo (UTC+2 in winter). */
const firstAtTen = new Date("2026-12-01T08:30:00Z");

beforeEach(() => {
  (connection as unknown as { __reset: () => void }).__reset();
  mocks.settings = { feature_whatsapp_report_pro: "true" };
  mocks.candidates = [{ userId: 5, userType: "local", waNumber: "201000000005" }];
  mocks.locals = [{ id: 5, plan: "pro", phone: "01000000005", phoneVerifiedAt: new Date("2026-10-01T00:00:00Z") }];
  mocks.reported = false;
  mocks.salaryDay = 1;
  mocks.enqueue.mockClear();
  mocks.inserted.length = 0;
  mocks.onSelect = null;
});

describe("which month closed", () => {
  it("closes a calendar month on the 1st and names it", () => {
    const cycle = closedCycle(firstAtTen, 1)!;
    expect(cycle).not.toBeNull();
    expect(cycleLabel(cycle.period.startDate, cycle.period.endDate, 1)).toBe("نوفمبر 2026");
  });

  it("closes a payday month on payday, and on no other day", () => {
    const payday = new Date("2026-12-25T09:00:00Z");
    const cycle = closedCycle(payday, 25)!;
    expect(cycleLabel(cycle.period.startDate, cycle.period.endDate, 25)).toBe("25 نوفمبر – 24 ديسمبر");
    expect(closedCycle(new Date("2026-12-20T09:00:00Z"), 25)).toBeNull();
    // Still due two days later, when a run missed the day (a restart, the daily cap).
    expect(closedCycle(new Date("2026-12-27T09:00:00Z"), 25)).not.toBeNull();
  });

  it("reads the hour in Cairo, not on the server", () => {
    expect(cairoHour(firstAtTen)).toBe(10);
  });
});

describe("the hourly run", () => {
  it("queues the closed month's figures for someone who agreed, once", async () => {
    const run = await runMonthlyReportJob(firstAtTen);
    expect(run).toMatchObject({ due: 1, queued: 1 });
    expect(mocks.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "201000000005",
        purpose: "report",
        message: expect.objectContaining({ name: "smartspend_monthly_report", body: ["نوفمبر 2026", "8,450 ج.م", "الأكل"] }),
      }),
    );
    expect(mocks.inserted).toEqual([expect.objectContaining({ month: "2026-11", totalAmount: "8450.40" })]);
    expect(mocks.inserted[0]).not.toHaveProperty("aiReport");
  });

  it("sends nothing twice: a report already queued since the month closed counts", async () => {
    mocks.reported = true;
    const run = await runMonthlyReportJob(firstAtTen);
    expect(run).toMatchObject({ due: 1, queued: 0, skipped: 1 });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("waits for the console's hour and stops at nine in the evening", async () => {
    mocks.settings.whatsapp_report_hour = "11";
    expect(await runMonthlyReportJob(firstAtTen)).toMatchObject({ queued: 0 });
    expect(await runMonthlyReportJob(new Date("2026-12-01T20:00:00Z"))).toMatchObject({ queued: 0 });
  });

  it("does nothing when the console turned reports off", async () => {
    mocks.settings.whatsapp_reports_enabled = "false";
    expect(await runMonthlyReportJob(firstAtTen)).toEqual({ due: 0, queued: 0, skipped: 0, failed: 0 });
  });

  it("skips a phone account whose number was never proved and has no linked WhatsApp", async () => {
    mocks.candidates = [{ userId: 5, userType: "local", waNumber: null }];
    mocks.locals = [{ id: 5, plan: "pro", phone: "01000000005", phoneVerifiedAt: null }];
    const run = await runMonthlyReportJob(firstAtTen);
    expect(run).toEqual({ due: 1, queued: 0, skipped: 1, failed: 0 });
    expect(mocks.enqueue).not.toHaveBeenCalled();
  });

  it("loads candidates in bounded batches and stops querying once the run cap is filled", async () => {
    mocks.settings.whatsapp_report_max_per_run = "3";
    const pages = [
      [
        { id: 1, userId: 101, userType: "local", waNumber: "201000000101" },
        { id: 2, userId: 102, userType: "local", waNumber: "201000000102" },
      ],
      [
        { id: 3, userId: 103, userType: "local", waNumber: "201000000103" },
        { id: 4, userId: 104, userType: "local", waNumber: "201000000104" },
      ],
      [
        { id: 5, userId: 105, userType: "local", waNumber: "201000000105" },
        { id: 6, userId: 106, userType: "local", waNumber: "201000000106" },
      ],
    ];
    let contactPagesFetched = 0;
    let localBatchesFetched = 0;
    mocks.onSelect = (table) => {
      if (table === whatsappContacts) {
        const page = pages[contactPagesFetched] ?? [];
        contactPagesFetched += 1;
        return page;
      }
      if (table === localUsers) {
        const page = pages[localBatchesFetched] ?? [];
        localBatchesFetched += 1;
        return page.map((c) => ({ id: c.userId, plan: "pro", phone: null, phoneVerifiedAt: null }));
      }
      return [];
    };

    const run = await runMonthlyReportJob(firstAtTen, { candidateBatchSize: 2 });
    expect(run).toEqual({ due: 3, queued: 3, skipped: 0, failed: 0 });
    expect(mocks.enqueue).toHaveBeenCalledTimes(3);
    // Stopped after page 2 filled cap=3; never fetched page 3.
    expect(contactPagesFetched).toBe(2);
    expect(localBatchesFetched).toBe(2);
  });
});
