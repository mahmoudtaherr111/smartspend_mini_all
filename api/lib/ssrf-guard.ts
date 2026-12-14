import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
]);

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".internal",
  ".localdomain",
  ".home.arpa",
];

function parseIpv4(ip: string): number[] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : -1));
  if (nums.some((n) => n < 0 || n > 255)) return null;
  return nums;
}

function isPrivateIpv4(ip: string): boolean {
  const octets = parseIpv4(ip);
  if (!octets) return true;
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 (unspecified/current network)
  if (a === 10) return true; // 10.0.0.0/8 (RFC1918)
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 127) return true; // 127.0.0.0/8 (loopback)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (RFC1918)
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24
  if (a === 192 && b === 0 && c === 2) return true; // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (RFC1918)
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24 (TEST-NET-2)
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24 (TEST-NET-3)
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved/broadcast
  return false;
}

function expandIpv6Hex(rawIp: string): number[] | null {
  const withoutZone = rawIp.split("%")[0].toLowerCase();
  if (withoutZone.includes(".")) {
    const lastColon = withoutZone.lastIndexOf(":");
    const v4Part = withoutZone.slice(lastColon + 1);
    const octets = parseIpv4(v4Part);
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    return expandIpv6Hex(`${withoutZone.slice(0, lastColon + 1)}${hi}:${lo}`);
  }
  const halves = withoutZone.split("::");
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(":") : [];
  const right = halves[1] ? halves[1].split(":") : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && left.length !== 8) return null;
  if (halves.length === 2 && missing < 0) return null;
  const full =
    halves.length === 2
      ? [...left, ...Array<string>(missing).fill("0"), ...right]
      : left;
  if (full.length !== 8) return null;
  const groups = full.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : -1));
  if (groups.some((n) => n < 0 || n > 0xffff)) return null;
  return groups;
}

function ipv4FromTwoGroups(hi: number, lo: number): string {
  const a = (hi >> 8) & 0xff;
  const b = hi & 0xff;
  const c = (lo >> 8) & 0xff;
  const d = lo & 0xff;
  return `${a}.${b}.${c}.${d}`;
}

/** Returns true if an IPv4 or IPv6 address is loopback, private, link-local, metadata, or reserved. */
export function isPrivateOrReservedIp(rawIp: string): boolean {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, "");
  const version = isIP(trimmed);
  if (version === 4) {
    return isPrivateIpv4(trimmed);
  }
  if (version === 6) {
    const groups = expandIpv6Hex(trimmed);
    if (!groups) return true;
    // ::/96 (covers ::, ::1, and deprecated IPv4-compatible ::a.b.c.d)
    if (groups.slice(0, 6).every((g) => g === 0)) return true;
    // IPv4-mapped ::ffff:a.b.c.d
    if (
      groups.slice(0, 5).every((g) => g === 0) &&
      groups[5] === 0xffff
    ) {
      return isPrivateIpv4(ipv4FromTwoGroups(groups[6], groups[7]));
    }
    // IPv4-translated ::ffff:0:a.b.c.d
    if (
      groups.slice(0, 4).every((g) => g === 0) &&
      groups[4] === 0xffff &&
      groups[5] === 0
    ) {
      return true;
    }
    // NAT64 well-known (64:ff9b::/96) and local-use (64:ff9b:1::/48)
    if (groups[0] === 0x0064 && groups[1] === 0xff9b) {
      if (groups[2] === 1) return true;
      if (groups.slice(2, 6).every((g) => g === 0)) {
        return isPrivateIpv4(ipv4FromTwoGroups(groups[6], groups[7]));
      }
    }
    const first = groups[0];
    if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
    if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
    if ((first & 0xffc0) === 0xfec0) return true; // fec0::/10 deprecated site-local
    if ((first & 0xff00) === 0xff00) return true; // ff00::/8 multicast
    if (first === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true; // 100::/64 discard
    if (first === 0x2001 && groups[1] === 0x0000) return true; // 2001::/32 Teredo tunneling
    if (first === 0x2001 && groups[1] === 0x0db8) return true; // 2001:db8::/32 documentation
    if (first === 0x2002) return true; // 2002::/16 6to4 tunneling
    return false;
  }
  return true;
}

/**
 * Validates that a URL is syntactically a public HTTPS URL with no embedded credentials
 * and no loopback/local/private hostnames or IP literals.
 */
export function validatePublicHttpsUrlSyntax(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error("Invalid URL format");
  }

  if (parsed.protocol !== "https:") {
    throw new Error("Only HTTPS URLs are permitted");
  }
  if (parsed.username || parsed.password) {
    throw new Error("Credentials in URL are not permitted");
  }

  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) {
    throw new Error("URL hostname is required");
  }
  if (
    BLOCKED_HOSTNAMES.has(host) ||
    BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))
  ) {
    throw new Error("Private or internal hostnames are not permitted");
  }

  const unbracketed = host.replace(/^\[|\]$/g, "");
  if (isIP(unbracketed)) {
    if (isPrivateOrReservedIp(unbracketed)) {
      throw new Error("Private or reserved IP addresses are not permitted");
    }
    return parsed;
  }

  if (!host.includes(".")) {
    throw new Error("Single-label internal hostnames are not permitted");
  }

  return parsed;
}

type LookupFn = (
  hostname: string,
  options: { all: true; verbatim: true },
) => Promise<Array<{ address: string; family: number }>>;

/**
 * Full SSRF protection: validates HTTPS syntax and verifies that every DNS-resolved
 * IP address for the target host is publicly routable.
 */
export async function assertSafePublicHttpsUrl(
  rawUrl: string,
  lookupFn: LookupFn = dnsLookup,
): Promise<URL> {
  const parsed = validatePublicHttpsUrlSyntax(rawUrl);
  const unbracketed = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(unbracketed)) {
    return parsed;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await lookupFn(unbracketed, { all: true, verbatim: true });
  } catch {
    throw new Error("Unable to resolve remote hostname");
  }
  if (!records || records.length === 0) {
    throw new Error("Remote hostname resolved to no addresses");
  }
  for (const record of records) {
    if (isPrivateOrReservedIp(record.address)) {
      throw new Error("Remote hostname resolved to a private or reserved IP address");
    }
  }

  return parsed;
}

/** Web push endpoints come from these services only: Chrome and Edge (FCM), Firefox, Windows, Safari. */
const BROWSER_PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "updates.push.services.mozilla.com", "web.push.apple.com"];
const BROWSER_PUSH_SUFFIXES = [".notify.windows.com", ".push.apple.com"];
export function isBrowserPushHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return BROWSER_PUSH_HOSTS.includes(host) || BROWSER_PUSH_SUFFIXES.some((suffix) => host.endsWith(suffix));
}
