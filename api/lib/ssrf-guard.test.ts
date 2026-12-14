import { describe, expect, it } from "vitest";
import {
  assertSafePublicHttpsUrl,
  isBrowserPushHost,
  isPrivateOrReservedIp,
  validatePublicHttpsUrlSyntax,
} from "./ssrf-guard";

describe("SSRF guard (assertSafePublicHttpsUrl)", () => {
  it("classifies private, loopback, link-local, metadata, and reserved IPs accurately", () => {
    const blocked = [
      "0.0.0.0",
      "10.0.0.1",
      "100.64.0.1",
      "127.0.0.1",
      "127.1.2.3",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "224.0.0.1",
      "255.255.255.255",
      "::",
      "::1",
      "fc00::1",
      "fd12:3456:789a::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.5",
      "::127.0.0.1",
      "::169.254.169.254",
      "::ffff:0:127.0.0.1",
      "64:ff9b::169.254.169.254",
      "64:ff9b::127.0.0.1",
      "64:ff9b:1::1",
      "2002:a9fe:a9fe::1",
      "2001::1",
      "fec0::1",
    ];
    for (const ip of blocked) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }

    const allowed = ["1.1.1.1", "8.8.8.8", "104.21.10.2", "2606:4700:4700::1111", "64:ff9b::1.1.1.1"];
    for (const ip of allowed) {
      expect(isPrivateOrReservedIp(ip), `expected ${ip} to be public`).toBe(false);
    }
  });

  it("rejects non-HTTPS schemes, credentials, internal hostnames, and private IP literals", () => {
    const rejected = [
      "http://api.openai.com/v1",
      "file:///etc/passwd",
      "ftp://example.com/file",
      "https://user:pass@api.openai.com/v1",
      "https://localhost/api",
      "https://sub.localhost/api",
      "https://redis/v1",
      "https://metadata.google.internal/computeMetadata/v1/",
      "https://service.internal/v1",
      "https://127.0.0.1/v1",
      "https://169.254.169.254/latest/meta-data/",
      "https://10.0.0.5/v1",
      "https://192.168.0.1/v1",
      "https://[::1]/v1",
      "not-a-url",
    ];
    for (const url of rejected) {
      expect(() => validatePublicHttpsUrlSyntax(url), `expected ${url} to throw`).toThrow();
    }
  });

  it("blocks hostnames whose DNS records resolve to any private or metadata IP", async () => {
    await expect(
      assertSafePublicHttpsUrl("https://evil.example.com/v1", async () => [
        { address: "1.1.1.1", family: 4 },
        { address: "169.254.169.254", family: 4 },
      ]),
    ).rejects.toThrow(/private or reserved/i);

    await expect(
      assertSafePublicHttpsUrl("https://rebinding.example.com/v1", async () => [
        { address: "::ffff:127.0.0.1", family: 6 },
      ]),
    ).rejects.toThrow(/private or reserved/i);
  });

  it("permits valid public HTTPS URLs whose DNS records are all public", async () => {
    const parsed = await assertSafePublicHttpsUrl("https://api.openai.com/v1", async () => [
      { address: "104.18.7.192", family: 4 },
    ]);
    expect(parsed.origin).toBe("https://api.openai.com");
    expect(parsed.pathname).toBe("/v1");
  });
});

describe("isBrowserPushHost", () => {
  it("accepts the browsers' own push services only", () => {
    for (const host of ["fcm.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com", "wns2-par02p.notify.windows.com", "api.push.apple.com"]) {
      expect(isBrowserPushHost(host)).toBe(true);
    }
    for (const host of ["evil.com", "fcm.googleapis.com.evil.com", "notify.windows.com.evil.com", "169.254.169.254", "localhost", "push.apple.com.attacker.net"]) {
      expect(isBrowserPushHost(host)).toBe(false);
    }
  });
});
