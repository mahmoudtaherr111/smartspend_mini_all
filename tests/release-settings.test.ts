// A store build must not come out without the settings that switch its features on, and every release reads the one
// domain the server is set up with.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const BASH = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";

function check(store: boolean, present: Record<string, string>) {
  try {
    const output = execFileSync(BASH, ["scripts/release/require-settings.sh", String(store), "SMARTSPEND_DOMAIN", "TURNSTILE_SITE_KEY"], {
      env: { PATH: process.env.PATH, Path: process.env.Path, ...present },
      encoding: "utf8",
    });
    return { code: 0, output };
  } catch (error) {
    const failed = error as { status: number; stdout: string };
    return { code: failed.status, output: failed.stdout };
  }
}

describe("release settings", () => {
  it("stop a store build when one is missing, and only warn a test build", () => {
    const store = check(true, { SMARTSPEND_DOMAIN: "api.example.com" });
    expect(store.code).toBe(1);
    expect(store.output).toContain("TURNSTILE_SITE_KEY");
    expect(check(false, {}).code).toBe(0);
    expect(check(true, { SMARTSPEND_DOMAIN: "api.example.com", TURNSTILE_SITE_KEY: "0x4" }).code).toBe(0);
  });

  for (const file of [".github/workflows/android-release.yml", ".github/workflows/ios-release.yml"]) {
    it(`${file} checks them, asks the server's health and has no address of its own`, () => {
      const workflow = readFileSync(file, "utf8");
      expect(workflow).toContain("scripts/release/require-settings.sh");
      expect(workflow).toContain('RAW_API_URL="https://${SMARTSPEND_DOMAIN}"');
      expect(workflow).toContain('"$API_URL/health"');
      expect(workflow).not.toContain("api.smartspend.app");
    });
  }

  it("keeps GOOGLE_IOS_CLIENT_ID optional until Sign in with Apple is enabled", () => {
    const iosWorkflow = readFileSync(".github/workflows/ios-release.yml", "utf8");
    expect(iosWorkflow).toContain("SIGN_IN_WITH_APPLE_ENABLED");
    expect(iosWorkflow).toContain('if [ "$STORE_RUN" = "true" ] && [ -n "$GOOGLE_IOS_CLIENT_ID" ] && [ "$SIGN_IN_WITH_APPLE_ENABLED" != "true" ]');
    expect(iosWorkflow).not.toMatch(/NAMES=\([^)]*GOOGLE_IOS_CLIENT_ID/);
  });

  it("the server's proxy, certificate and address come from the same setting", () => {
    const compose = readFileSync("docker-compose.prod.yml", "utf8");
    expect(compose).toContain("APP_URL: https://${SMARTSPEND_DOMAIN:?");
    // Each service's own lines, from its name to the next one's.
    const services = new Map(compose.split(/\r?\n(?= {2}[a-z][\w-]*:\r?\n)/).map((block) => [block.trim().split(":")[0], block]));
    for (const name of ["proxy", "certbot", "certs-init"]) expect(services.get(name), name).toContain("SMARTSPEND_DOMAIN");
    const nginx = readFileSync("docker/nginx/templates/default.conf.template", "utf8");
    expect(nginx).toContain("server_name ${SMARTSPEND_DOMAIN};");
    expect(nginx).not.toMatch(/smartspend\.(ai|app)/);
  });
});

describe("the proxy's certificate", () => {
  it("is taken when certbot has written one, again after a renewal, and only then", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "cert-"));
    const live = path.join(root, "live", "api.example.com");
    const certs = path.join(root, "certs");
    mkdirSync(live, { recursive: true });
    mkdirSync(certs);
    writeFileSync(path.join(certs, "fullchain.pem"), "placeholder");
    const env = {
      PATH: process.env.PATH,
      Path: process.env.Path,
      SMARTSPEND_DOMAIN: "api.example.com",
      LETSENCRYPT_LIVE_DIR: path.join(root, "live").replaceAll("\\", "/"),
      PROXY_CERT_DIR: certs.replaceAll("\\", "/"),
    };
    // What the loop asks every minute: did a newer certificate arrive? (nginx reloads when it did.)
    const taken = () => {
      execFileSync(BASH, ["docker/proxy/certificate.sh", "once"], { env });
      return readFileSync(path.join(certs, "fullchain.pem"), "utf8");
    };
    expect(taken()).toBe("placeholder");
    for (const issued of ["issued", "renewed"]) {
      writeFileSync(path.join(live, "fullchain.pem"), issued);
      writeFileSync(path.join(live, "privkey.pem"), `key of ${issued}`);
      expect(taken()).toBe(issued);
      expect(readFileSync(path.join(certs, "privkey.pem"), "utf8")).toBe(`key of ${issued}`);
    }
    rmSync(root, { recursive: true, force: true });
  });
});
