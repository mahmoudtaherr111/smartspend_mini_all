/**
 * The general monthly AI budget's pure parts: which ledger channels never count against it, and how an admin's reset
 * marker is read. The query itself runs on MySQL in `tests/ai-general-budget.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { generalUsageResetAfter, generalUsageResetKey, OWN_ALLOWANCE_CHANNELS } from "./ai-usage-policy";

describe("general AI budget", () => {
  it("leaves out recordings, bank messages and the live call, which have allowances of their own", () => {
    expect([...OWN_ALLOWANCE_CHANNELS].sort()).toEqual(["capture", "chat", "parse", "sms", "speech", "voice", "whatsapp"]);
    for (const general of ["image", "goal", "report", "business"]) {
      expect(OWN_ALLOWANCE_CHANNELS as readonly string[]).not.toContain(general);
    }
  });

  it("names the reset marker per person", () => {
    expect(generalUsageResetKey({ id: 42, type: "local" })).toBe("user_token_reset_local_42");
    expect(generalUsageResetKey({ id: 42, type: "oauth" })).toBe("user_token_reset_oauth_42");
  });

  it("applies a reset only in the Cairo month it was made in", () => {
    expect(generalUsageResetAfter("2026-11:1234", "2026-11")).toBe(1234);
    expect(generalUsageResetAfter("2026-11:0", "2026-11")).toBe(0);
    // A reset from last month: the new month already starts from nothing.
    expect(generalUsageResetAfter("2026-10:1234", "2026-11")).toBeNull();
  });

  it("ignores a missing or malformed marker", () => {
    expect(generalUsageResetAfter(undefined, "2026-11")).toBeNull();
    expect(generalUsageResetAfter("", "2026-11")).toBeNull();
    expect(generalUsageResetAfter("1234", "2026-11")).toBeNull();
    expect(generalUsageResetAfter("2026-11:-5", "2026-11")).toBeNull();
    expect(generalUsageResetAfter("2026-11:abc", "2026-11")).toBeNull();
  });
});
