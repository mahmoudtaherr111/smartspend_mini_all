// The store builds carry a real version. The capture routes refuse a build older than CAPTURE_MIN_CLIENT_VERSION
// (426), and the app once shipped as 0.1.0 while the Android release never set a version, so the first store build
// would have had bank-message capture refused from its first message.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CAPTURE_MIN_CLIENT_VERSION } from "../../api/capture-v1-routes";
import { olderThan } from "../../api/lib/capture/access";

const WORKFLOWS = [".github/workflows/android-release.yml", ".github/workflows/ios-release.yml"] as const;

function pubspecVersion(): { name: string; build: string } {
  const match = /^version:\s*([0-9]+\.[0-9]+\.[0-9]+)\+([0-9]+)\s*$/m.exec(readFileSync("mobile/app/pubspec.yaml", "utf8"));
  if (!match) throw new Error("mobile/app/pubspec.yaml has no version of the form 1.2.3+4");
  return { name: match[1], build: match[2] };
}

/** Every `flutter build` command of a workflow, with its continuation lines. */
function buildCommands(workflow: string): string[] {
  const lines = readFileSync(workflow, "utf8").split(/\r?\n/);
  const commands: string[] = [];
  lines.forEach((line, index) => {
    if (!/^\s*flutter build (appbundle|apk|ios|ipa)\b/.test(line)) return;
    let command = line;
    for (let next = index; lines[next].trimEnd().endsWith("\\"); next++) command += `\n${lines[next + 1]}`;
    commands.push(command);
  });
  return commands;
}

describe("release versions", () => {
  it("the app's own version is one the capture routes accept", () => {
    expect(olderThan(pubspecVersion().name, CAPTURE_MIN_CLIENT_VERSION)).toBe(false);
  });

  for (const workflow of WORKFLOWS) {
    it(`${workflow} gives every store build a version name and a build number`, () => {
      const commands = buildCommands(workflow);
      expect(commands.length).toBeGreaterThan(0);
      for (const command of commands) {
        expect(command).toMatch(/--build-name="\$[A-Z_]+"/);
        expect(command).toMatch(/--build-number="\$[A-Z_]+"/);
      }
    });

    it(`${workflow} takes the version from the release tag`, () => {
      const text = readFileSync(workflow, "utf8");
      expect(text).toContain('TAG_VERSION="${GITHUB_REF_NAME#v}"');
      expect(text).toMatch(/grep -E '\^version:' mobile\/app\/pubspec\.yaml/);
    });
  }
});
