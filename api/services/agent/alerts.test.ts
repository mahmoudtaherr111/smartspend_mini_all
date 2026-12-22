import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
vi.mock("../../lib/redis-client", () => ({
  stateGet: vi.fn(async (key: string) => store.get(key) ?? null),
  stateSet: vi.fn(async (key: string, _seconds: number, value: string) => void store.set(key, value)),
}));

import { alertsTold, noteAlertsTold, toldNote } from "./alerts";

const user = { id: 7, type: "local" };
const picture = {
  negativeWallets: [{ name: "qnb", balance: -200, observedDay: null }],
  repeatedCharges: [{ label: "اشتراك كلاود", amount: 700, count: 2, days: ["2026-12-16"] }],
};

describe("an alert is told once, not in every answer", () => {
  beforeEach(() => store.clear());

  it("remembers only the alert the answer said, and leaves that one out of the next answers", async () => {
    expect(toldNote(await alertsTold(user, picture), picture)).toBeNull();
    await noteAlertsTold(user, picture, [], "اشتراك كلاود متسجل مرتين بنفس المبلغ.");
    const told = await alertsTold(user, picture);
    expect(told).toEqual(["repeat:اشتراك كلاود"]);
    expect(toldNote(told, picture)).toContain("«اشتراك كلاود»");
    expect(toldNote(told, picture)).not.toContain("qnb");
  });

  it("keeps what was told before when another is told", async () => {
    await noteAlertsTold(user, picture, ["repeat:اشتراك كلاود"], "رصيد QNB بالسالب.");
    expect(await alertsTold(user, picture)).toEqual(["repeat:اشتراك كلاود", "wallet:qnb"]);
  });

  it("says and stores nothing for an answer that told none, or a month without alerts", async () => {
    await noteAlertsTold(user, picture, [], "صرفت 200 جنيه النهارده.");
    expect(store.size).toBe(0);
    expect(await alertsTold(user, null)).toEqual([]);
    expect(await alertsTold(user, { negativeWallets: [], repeatedCharges: [] })).toEqual([]);
  });
});
