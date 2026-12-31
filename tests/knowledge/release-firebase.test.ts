import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ANDROID_WORKFLOW = ".github/workflows/android-release.yml";
const IOS_WORKFLOW = ".github/workflows/ios-release.yml";
const REQUIRE_SETTINGS = "scripts/release/require-settings.sh";
const BASH_BIN =
  process.platform === "win32" && existsSync("C:\\Program Files\\Git\\bin\\bash.exe")
    ? "C:\\Program Files\\Git\\bin\\bash.exe"
    : "bash";

function runRequireSettings(store: "true" | "false", value: string) {
  return spawnSync(BASH_BIN, [REQUIRE_SETTINGS, store, "FIREBASE_CONFIG_B64"], {
    env: { ...process.env, FIREBASE_CONFIG_B64: value },
    encoding: "utf8",
  });
}

describe("release Firebase config checks", () => {
  it("fails store builds when a required secret is missing or whitespace-only", () => {
    for (const value of ["", "   ", "\n\t"]) {
      const res = runRequireSettings("true", value);
      expect(res.status, `expected non-zero exit for ${JSON.stringify(value)}`).not.toBe(0);
    }
    const ok = runRequireSettings("true", "eyJ0ZXN0IjoxfQ==");
    expect(ok.status).toBe(0);
    const testBuild = runRequireSettings("false", "");
    expect(testBuild.status).toBe(0);
  });

  it("android-release.yml requires and validates google-services.json on store builds", () => {
    const text = readFileSync(ANDROID_WORKFLOW, "utf8");
    expect(text).toContain("GOOGLE_SERVICES_JSON_B64");
    expect(text).toContain("google-services.json");
    expect(text).toContain("project_info");
    expect(text).toContain('tr -d \'[:space:]\'');
    expect(text).toContain('elif [ "$STORE_RUN" = "true" ]; then');
  });

  it("ios-release.yml requires and validates GoogleService-Info.plist on store builds", () => {
    const text = readFileSync(IOS_WORKFLOW, "utf8");
    expect(text).toContain("GOOGLE_SERVICE_INFO_PLIST_B64");
    expect(text).toContain("GoogleService-Info.plist");
    expect(text).toContain("GOOGLE_APP_ID");
    expect(text).toContain('tr -d \'[:space:]\'');
    expect(text).toContain('elif [ "$STORE_RUN" = "true" ]; then');
  });
});
