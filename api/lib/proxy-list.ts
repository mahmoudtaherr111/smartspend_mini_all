import { BlockList, isIP } from "node:net";

/** Reads "127.0.0.1,172.16.0.0/12" into addresses and ranges, and names every entry that is neither. */
export function readProxyList(value: string): { list: BlockList; unreadable: string[] } {
  const list = new BlockList();
  const unreadable: string[] = [];
  for (const entry of value.split(",").map((part) => part.trim()).filter(Boolean)) {
    const [address, prefix, ...rest] = entry.split("/");
    const family = isIP(address);
    const bits = prefix === undefined ? undefined : Number(prefix);
    const validPrefix = bits === undefined || (/^\d+$/.test(prefix!) && bits <= (family === 6 ? 128 : 32));
    if (!family || rest.length || !validPrefix) {
      unreadable.push(entry);
      continue;
    }
    const type = family === 6 ? "ipv6" : "ipv4";
    if (bits === undefined) list.addAddress(address, type);
    else list.addSubnet(address, bits, type);
  }
  return { list, unreadable };
}

let cachedAllowlistSource: string | undefined;
let cachedAllowlist: BlockList | null = null;

/**
 * Whether `ip` is permitted by an IP/CIDR allowlist (such as `ADMIN_ALLOWED_IPS`). When the allowlist is empty or
 * unset, any address passes. IPv4-mapped IPv6 addresses (`::ffff:a.b.c.d`) are checked as IPv4.
 */
export function isIpInAllowlist(rawIp: string, allowlist: string | undefined): boolean {
  const trimmed = (allowlist ?? "").trim();
  if (!trimmed) return true;
  if (cachedAllowlistSource !== trimmed) {
    cachedAllowlist = readProxyList(trimmed).list;
    cachedAllowlistSource = trimmed;
  }
  const normalized = rawIp.trim().replace(/^::ffff:/i, "");
  const family = isIP(normalized);
  if (!family || !cachedAllowlist) return false;
  return cachedAllowlist.check(normalized, family === 6 ? "ipv6" : "ipv4");
}
