// An alert rings outside the app, and its quiet period starts only when it reached somebody.
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => {
  process.env.ALERT_WEBHOOK_URL = "http://127.0.0.1:39817/hook";
  return { database: "down" as "down" | "up", inserted: 0 };
});

vi.mock("../api/queries/connection", () => {
  const db = {
    select: () => ({
      from: () => ({
        where: async () => {
          if (state.database === "down") throw new Error("connect ECONNREFUSED");
          return [{ id: 1 }];
        },
      }),
    }),
    insert: () => ({
      values: async (rows: unknown[]) => {
        state.inserted += rows.length;
      },
    }),
  };
  return { db, getDb: () => db, mysqlPool: {}, databaseAnswers: async () => false };
});

vi.mock("../api/lib/ai-ledger", () => ({ generalCostUsdSince: async () => 60 }));

import { assertDailyAiCost } from "../api/lib/feature-switches";
import { notifyAdmins } from "../api/services/admin-alerts";

const received: Array<{ text: string }> = [];
let answer = 200;
const hook = http.createServer((request, response) => {
  let body = "";
  request.on("data", (chunk) => (body += chunk));
  request.on("end", () => {
    received.push(JSON.parse(body));
    response.writeHead(answer).end();
  });
});

beforeAll(() => new Promise<void>((resolve) => hook.listen(39817, "127.0.0.1", () => resolve())));
afterAll(() => new Promise<void>((resolve) => void hook.close(() => resolve())));
beforeEach(() => {
  received.length = 0;
  answer = 200;
  state.database = "down";
  state.inserted = 0;
  expect((hook.address() as AddressInfo).port).toBe(39817);
});

describe("an alert to the admins", () => {
  it("rings with the database down, once per quiet period", async () => {
    await expect(notifyAdmins("قاعدة البيانات مش بترد", "افتح السيرفر", "test:db-down", 3600)).resolves.toBe(1);
    await expect(notifyAdmins("قاعدة البيانات مش بترد", "افتح السيرفر", "test:db-down", 3600)).resolves.toBe(0);
    expect(received).toEqual([{ text: "SmartSpend: قاعدة البيانات مش بترد\nافتح السيرفر" }]);
  });

  it("is sent again when it reached nobody", async () => {
    answer = 500;
    await expect(notifyAdmins("t", "b", "test:nobody", 3600)).rejects.toThrow("ECONNREFUSED");
    answer = 200;
    state.database = "up";
    await expect(notifyAdmins("t", "b", "test:nobody", 3600)).resolves.toBe(2);
    expect(state.inserted).toBe(2);
    expect(received).toHaveLength(2);
  });
});

describe("AI stopping for everybody at the day's ceiling", () => {
  it("rings the admins once", async () => {
    state.database = "up";
    for (let call = 0; call < 3; call++) {
      await expect(assertDailyAiCost({ ai_daily_cost_cap_usd: "50" })).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    }
    await vi.waitFor(() => expect(received).toHaveLength(1), { timeout: 10_000 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(received.map((alert) => alert.text)).toEqual([expect.stringContaining("الذكاء الاصطناعي وقف النهارده")]);
  });
});
