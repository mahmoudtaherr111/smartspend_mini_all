/** Which session a request came in on: the token of its Bearer header, or of the website's cookie. */
import { getIncomingHeader } from "./get-client-ip";
import { hashSessionToken } from "./session-validation";

export function currentSessionToken(req: Parameters<typeof getIncomingHeader>[0]): string | null {
  const authorization = getIncomingHeader(req, "authorization");
  if (authorization?.startsWith("Bearer ")) return authorization.slice(7).trim() || null;
  const cookies = getIncomingHeader(req, "cookie") ?? "";
  for (const name of ["smartspend_token", "google_session"]) {
    const raw = cookies.match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`))?.[1]?.trim().replace(/^"(.*)"$/, "$1");
    if (!raw) continue;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export function currentSessionHash(req: Parameters<typeof getIncomingHeader>[0]): string | null {
  const token = currentSessionToken(req);
  return token ? hashSessionToken(token).hex : null;
}
