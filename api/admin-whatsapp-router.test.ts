import { beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({ value: {} as Record<string, string> }));

vi.mock("./queries/connection", () => ({
  db: {},
  getDb: vi.fn(() => ({})),
}));

vi.mock("./lib/settings-cache", () => ({
  getSystemSettings: vi.fn(async () => settings.value),
  invalidateSettingsCache: vi.fn(),
}));

import { adminWhatsappRouter } from "./admin-whatsapp-router";

const admin = () =>
  adminWhatsappRouter.createCaller({
    user: { id: 1, type: "oauth", name: "Admin", role: "admin", plan: "free", staffUntil: Date.now() + 3_600_000 },
    req: new Request("http://local.test/trpc"),
    ip: "127.0.0.1",
  } as never);

describe("WhatsApp verification in the admin console", () => {
  beforeEach(() => {
    settings.value = {};
  });

  it("shows the value sign-up reads, on and off", async () => {
    settings.value = { whatsapp_otp_enabled: "true" };
    await expect(admin().getSettings()).resolves.toMatchObject({ otpEnabled: true });
    settings.value = { whatsapp_otp_enabled: "false" };
    await expect(admin().getSettings()).resolves.toMatchObject({ otpEnabled: false });
  });
});
