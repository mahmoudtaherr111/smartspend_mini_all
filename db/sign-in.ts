/**
 * MySQL 8.4 keeps signed-in passwords in memory. While that memory is empty (a fresh install, any restart) it asks a
 * plain connection for the password encrypted with the server's key, which the driver fetches only when allowed to.
 * The database sits on a private network beside whoever connects, so the key cannot be swapped on the way.
 * Used by the server's pools, `drizzle.config.ts` (migrations) and `scripts/db-doctor.ts`.
 */
export function withPasswordSignIn(url: string): string {
  if (url.includes("allowPublicKeyRetrieval=")) return url;
  return `${url}${url.includes("?") ? "&" : "?"}allowPublicKeyRetrieval=true`;
}
