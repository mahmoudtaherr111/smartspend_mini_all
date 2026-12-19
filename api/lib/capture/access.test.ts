import { describe, expect, it } from "vitest";
import { captureOpenFor, olderThan } from "./access";

const owner = { userId: 12, userType: "local" };

describe("who capture is open to", () => {
  it("is open unless the admin turns it off, and follows the platforms and the beta list", () => {
    expect(captureOpenFor({}, owner)).toBe(true);
    expect(captureOpenFor({ capture_enabled: "false" }, owner)).toBe(false);
    expect(captureOpenFor({ capture_enabled: "true" }, owner, "android")).toBe(true);
    expect(captureOpenFor({ capture_enabled: "true", capture_platforms: "android" }, owner, "ios")).toBe(false);
    expect(captureOpenFor({ capture_enabled: "true", capture_beta_users: "oauth:12, local:7" }, owner)).toBe(false);
    expect(captureOpenFor({ capture_enabled: "true", capture_beta_users: "oauth:12, local:12" }, owner)).toBe(true);
  });

  it("refuses only builds older than the oldest allowed", () => {
    expect(olderThan("0.9.9", "1.0.0")).toBe(true);
    expect(olderThan("1.0.0+45", "1.0.0")).toBe(false);
    expect(olderThan("1.10.0", "1.9.3")).toBe(false);
    expect(olderThan("not-a-version", "1.0.0")).toBe(false);
  });
});
