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

export interface DatabaseConnectionOverrides {
  host?: string;
  port?: string | number;
  user?: string;
  password?: string;
  database?: string;
}

/**
 * Builds mysql2 connection/pool options from `DATABASE_URL` or separate fields.
 * When `host` or `password` is supplied separately (as production and development Compose do),
 * the password never passes through URL parsing, so characters like `#`, `/`, `@`, `?` and `%` work verbatim.
 */
export function mysqlConnectionConfig(
  url: string,
  overrides: DatabaseConnectionOverrides = {},
):
  | { host: string; port: number; user: string; password: string; database: string; allowPublicKeyRetrieval: true }
  | { uri: string } {
  const hasSeparateFields = overrides.host !== undefined || overrides.password !== undefined;
  if (!hasSeparateFields) {
    return { uri: withPasswordSignIn(url) };
  }
  const hasAllFields =
    Boolean(overrides.host) &&
    overrides.port !== undefined &&
    overrides.port !== "" &&
    overrides.user !== undefined &&
    overrides.password !== undefined &&
    overrides.database !== undefined;
  const parsed = hasAllFields ? null : new URL(url);
  const portRaw =
    overrides.port !== undefined && overrides.port !== "" ? Number(overrides.port) : Number(parsed!.port || 3306);
  const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 3306;
  return {
    host: overrides.host || parsed!.hostname,
    port,
    user: overrides.user ?? decodeURIComponent(parsed!.username),
    password: overrides.password ?? decodeURIComponent(parsed!.password),
    database: overrides.database ?? decodeURIComponent(parsed!.pathname.replace(/^\/+/, "")),
    allowPublicKeyRetrieval: true,
  };
}

/** Reads the database name for diagnostic output without requiring the password inside the URL. */
export function databaseName(url: string, overrides: DatabaseConnectionOverrides = {}): string {
  if (overrides.database) return overrides.database;
  return new URL(url).pathname.replace(/^\/+/, "");
}
