/**
 * Unified WhatsApp verification code sender limits:
 * - One code per minute and five per day per receiving number, across every caller (including 40 accounts
 *   requesting phone change to the same number).
 * - Generous per-IP limit (25 per 10 minutes) so mobile carrier NAT behind one address does not block a 6th user.
 * - Global daily OTP ceiling with admin alerts at 50% and 100%.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Context } from "../context";

const state = vi.hoisted(() => ({
  counters: new Map<string, number>(),
  claimed: new Set<string>(),
  sent: [] as Array<{ to: string; owner?: unknown }>,
  alerts: [] as Array<{ title: string; key: string }>,
  whatsappDown: false,
  settings: {
    whatsapp_otp_enabled: "true",
    whatsapp_otp_daily_global_cap: "1000",
  } as Record<string, string>,
}));

vi.mock("../queries/connection", () => ({
  db: {
    query: {
      localUsers: { findFirst: vi.fn(async () => undefined) },
    },
  },
}));

vi.mock("../lib/settings-cache", () => ({
  getSystemSettings: vi.fn(async () => state.settings),
}));

vi.mock("../lib/redis-client", () => ({
  executeSlidingWindowRateLimit: vi.fn(async (key: string, maxRequests: number) => {
    const count = (state.counters.get(key) ?? 0) + 1;
    state.counters.set(key, count);
    if (count > maxRequests) {
      return { allowed: false, remaining: 0, resetMs: 60_000 };
    }
    return { allowed: true, remaining: maxRequests - count, resetMs: 60_000 };
  }),
  releaseSlidingWindowHit: vi.fn(async (key: string) => {
    state.counters.set(key, Math.max(0, (state.counters.get(key) ?? 0) - 1));
  }),
  stateClaim: vi.fn(async (key: string) => {
    if (state.claimed.has(key)) return false;
    state.claimed.add(key);
    return true;
  }),
  cacheIncr: vi.fn(async (key: string) => {
    const next = (state.counters.get(key) ?? 0) + 1;
    state.counters.set(key, next);
    return next;
  }),
  stateGet: vi.fn(async () => null),
  stateSet: vi.fn(async () => undefined),
  stateDel: vi.fn(async () => undefined),
}));

vi.mock("./turnstile-service", () => ({
  guardOtpGeneration: vi.fn(async () => ({ verified: true })),
}));

vi.mock("./admin-alerts", () => ({
  notifyAdmins: vi.fn(async (title: string, _body: string, key: string) => {
    state.alerts.push({ title, key });
  }),
}));

vi.mock("../lib/whatsapp/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/whatsapp/client")>();
  return {
    ...actual,
    whatsAppConfig: () => ({ accessToken: "t", phoneNumberId: "1", apiVersion: "v23.0" }),
  };
});

vi.mock("../lib/whatsapp/outbox", () => ({
  sendMessageNow: vi.fn(async (input: { to: string; owner?: unknown }) => {
    if (state.whatsappDown) throw new Error("WhatsApp is down");
    state.sent.push({ to: input.to, owner: input.owner });
    return { id: state.sent.length, messageId: `wamid.${state.sent.length}` };
  }),
}));

vi.mock("./phone-challenge", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./phone-challenge")>();
  return {
    ...actual,
    startPhoneChallenge: vi.fn(async (phone: string) => ({
      code: "123456",
      ticket: `1.${phone}`,
      expiresAt: new Date(Date.now() + 600_000),
    })),
  };
});

import { profileRouter } from "../profile-router";
import { localAuthRouter } from "../local-auth-router";

beforeEach(() => {
  state.counters.clear();
  state.claimed.clear();
  state.sent.length = 0;
  state.alerts.length = 0;
  state.whatsappDown = false;
  state.settings = {
    whatsapp_otp_enabled: "true",
    whatsapp_otp_daily_global_cap: "1000",
  };
});

describe("unified WhatsApp verification code rate limits", () => {
  it("allows only 1 message and refuses 39 when 40 accounts request phone change to the same number", async () => {
    let accepted = 0;
    let refused = 0;

    for (let i = 1; i <= 40; i++) {
      const caller = profileRouter.createCaller({
        user: { id: i, type: "local", name: `User ${i}`, role: "user", plan: "free" },
        req: new Request("http://localhost/api/trpc/profile.requestPhoneChange", { method: "POST" }),
        ip: `197.38.1.${i}`,
      } as unknown as Context);

      try {
        await caller.requestPhoneChange({ newPhone: "01099990001" });
        accepted += 1;
      } catch (err) {
        if ((err as { code?: string }).code === "TOO_MANY_REQUESTS") refused += 1;
        else throw err;
      }
    }

    expect(accepted).toBe(1);
    expect(refused).toBe(39);
    expect(state.sent).toHaveLength(1);
  });

  it("enforces a 5-per-day cap per receiving number even when the per-minute bucket resets", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T10:00:00Z"));
    try {
      const target = "01099990002";
      for (let attempt = 1; attempt <= 5; attempt++) {
        // Advance past the 60-second per-number cooldown and clear its mocked Redis counter.
        vi.advanceTimersByTime(65_000);
        for (const key of [...state.counters.keys()]) {
          if (key.includes("otp-phone-min")) state.counters.delete(key);
        }
        const caller = localAuthRouter.createCaller({
          user: null,
          req: new Request("http://localhost/api/trpc/localAuth.generateVerificationCode", { method: "POST" }),
          ip: `197.38.2.${attempt}`,
        } as unknown as Context);
        await expect(caller.generateVerificationCode({ phone: target })).resolves.toMatchObject({ success: true });
      }

      vi.advanceTimersByTime(65_000);
      for (const key of [...state.counters.keys()]) {
        if (key.includes("otp-phone-min")) state.counters.delete(key);
      }
      const sixthCaller = localAuthRouter.createCaller({
        user: null,
        req: new Request("http://localhost/api/trpc/localAuth.generateVerificationCode", { method: "POST" }),
        ip: "197.38.2.99",
      } as unknown as Context);
      await expect(sixthCaller.generateVerificationCode({ phone: target })).rejects.toMatchObject({
        code: "TOO_MANY_REQUESTS",
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives back the day's count of a code that was never sent", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    const ask = () => {
      vi.advanceTimersByTime(65_000);
      for (const key of [...state.counters.keys()]) if (key.includes("-min:")) state.counters.delete(key);
      return localAuthRouter
        .createCaller({
          user: null,
          req: new Request("http://localhost/api/trpc/localAuth.generateVerificationCode", { method: "POST" }),
          ip: "197.38.5.1",
        } as unknown as Context)
        .generateVerificationCode({ phone: "01099990003" });
    };
    try {
      state.whatsappDown = true;
      for (let attempt = 0; attempt < 7; attempt++) await expect(ask()).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
      expect([...state.counters].filter(([key, count]) => !key.includes("-min:") && !key.includes("strict:") && !key.includes("pub:") && count > 0)).toEqual([]);

      state.whatsappDown = false;
      for (let attempt = 0; attempt < 5; attempt++) await expect(ask()).resolves.toMatchObject({ success: true });
      await expect(ask()).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows more than 5 distinct numbers from one shared mobile-carrier IP within 10 minutes", async () => {
    const sharedIp = "197.38.3.10";
    for (let i = 1; i <= 8; i++) {
      const caller = localAuthRouter.createCaller({
        user: null,
        req: new Request("http://localhost/api/trpc/localAuth.generateVerificationCode", { method: "POST" }),
        ip: sharedIp,
      } as unknown as Context);
      await expect(
        caller.generateVerificationCode({ phone: `0108888000${i}` }),
      ).resolves.toMatchObject({ success: true });
    }
    expect(state.sent).toHaveLength(8);
  });

  it("enforces the global daily OTP ceiling and alerts admins at half and at full capacity", async () => {
    state.settings.whatsapp_otp_daily_global_cap = "4";
    for (let i = 1; i <= 4; i++) {
      const caller = localAuthRouter.createCaller({
        user: null,
        req: new Request("http://localhost/api/trpc/localAuth.generateVerificationCode", { method: "POST" }),
        ip: `197.38.4.${i}`,
      } as unknown as Context);
      await expect(
        caller.generateVerificationCode({ phone: `0117777000${i}` }),
      ).resolves.toMatchObject({ success: true });
    }

    const fifth = localAuthRouter.createCaller({
      user: null,
      req: new Request("http://localhost/api/trpc/localAuth.generateVerificationCode", { method: "POST" }),
      ip: "197.38.4.5",
    } as unknown as Context);
    await expect(fifth.generateVerificationCode({ phone: "01177770005" })).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });

    expect(state.alerts.some((a) => a.key.includes("half"))).toBe(true);
    expect(state.alerts.some((a) => a.key.includes("cap"))).toBe(true);
  });
});
