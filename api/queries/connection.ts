import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "../../db/schema";
import * as relations from "../../db/relations";
import { areMigrationsCurrent } from "../../db/app-stop";
import { mysqlConnectionConfig } from "../../db/sign-in";
import { env } from "../lib/env";
import { hideQueryValuesFromConsole } from "../lib/log";
import { limitPool } from "./limits";

// A failed query carries every value it was writing; printing one must not print them (golden rule 10).
hideQueryValuesFromConsole();

const CONNECTIONS = env.NODE_ENV === "production" ? 30 : 10;

const dbConfig = mysqlConnectionConfig(env.DATABASE_URL, {
  host: env.DB_HOST,
  port: env.DB_PORT,
  user: env.DB_USER,
  password: env.DB_PASSWORD,
  database: env.DB_NAME,
});

export const mysqlPool = mysql.createPool({
  ...dbConfig,
  charset: "utf8mb4",
  waitForConnections: true,
  connectionLimit: CONNECTIONS,
  queueLimit: 0,
  connectTimeout: 10000,
  enableKeepAlive: true,
  keepAliveInitialDelay: 10000,
});

// A read nobody waits for any more must not go on in the database: the phone gives up after some seconds, the query did
// not, and each retry left another one running. MySQL ends a SELECT at the limit (it never applies to a write).
if (env.DB_READ_TIMEOUT_MS > 0) {
  mysqlPool.on("connection", (connection) => {
    connection.query(`SET SESSION max_execution_time = ${env.DB_READ_TIMEOUT_MS}`);
  });
}

const line = limitPool(mysqlPool as unknown as Parameters<typeof limitPool>[0], {
  connections: CONNECTIONS,
  readsPerAccount: Math.ceil(CONNECTIONS / 4),
  writers: Math.ceil((CONNECTIONS * 2) / 3),
  waitMs: env.DB_POOL_WAIT_MS,
  statementMs: env.DB_STATEMENT_TIMEOUT_MS,
});

let jobLockPool: mysql.Pool | undefined;

/**
 * The connections that hold scheduled jobs' advisory locks (`services/scheduler-lock.ts`), apart from
 * [mysqlPool]. A lock lives on its session for the whole run, and the job's own queries need connections of
 * their own: from one pool, ten jobs starting in the same minute took the ten connections of a development pool
 * and then waited forever for an eleventh, and every request behind them hung. Created on first use, so a
 * process without crons opens none; each connection only takes and releases a lock, and an idle one closes.
 */
export function jobLockConnections(): mysql.Pool {
  jobLockPool ??= mysql.createPool({
    ...dbConfig,
    charset: "utf8mb4",
    waitForConnections: true,
    connectionLimit: 40,
    maxIdle: 2,
    idleTimeout: 60_000,
    queueLimit: 0,
    connectTimeout: 10000,
    enableKeepAlive: true,
    keepAliveInitialDelay: 10000,
  });
  return jobLockPool;
}

// Threshold-based slow query logging (P0 & P8 Observability)
function logSlowQuery(sqlString: string, durationMs: number) {
  if (env.LOG_SLOW_QUERIES !== "true") return;
  const threshold = env.SLOW_QUERY_THRESHOLD_MS;
  if (durationMs >= threshold) {
    const preview = typeof sqlString === "string" ? sqlString.replace(/\s+/g, " ").trim().slice(0, 500) : String(sqlString);
    console.warn(`[SLOW QUERY] ${durationMs.toFixed(2)}ms (threshold: ${threshold}ms) -> ${preview}`);
  }
}

const origQuery = mysqlPool.query.bind(mysqlPool);
const origExecute = mysqlPool.execute.bind(mysqlPool);
const origGetConnection = mysqlPool.getConnection.bind(mysqlPool);

(mysqlPool as any).query = async function (...args: any[]) {
  const start = performance.now();
  try {
    return await (origQuery as any)(...args);
  } finally {
    const duration = performance.now() - start;
    const querySql = typeof args[0] === "string" ? args[0] : args[0]?.sql || "";
    logSlowQuery(querySql, duration);
  }
};

(mysqlPool as any).execute = async function (...args: any[]) {
  const start = performance.now();
  try {
    return await (origExecute as any)(...args);
  } finally {
    const duration = performance.now() - start;
    const querySql = typeof args[0] === "string" ? args[0] : args[0]?.sql || "";
    logSlowQuery(querySql, duration);
  }
};

(mysqlPool as any).getConnection = async function () {
  const conn = await origGetConnection();
  const connQuery = conn.query.bind(conn);
  const connExecute = conn.execute.bind(conn);

  conn.query = (async (...args: any[]) => {
    const start = performance.now();
    try {
      return await (connQuery as any)(...args);
    } finally {
      const duration = performance.now() - start;
      const querySql = typeof args[0] === "string" ? args[0] : args[0]?.sql || "";
      logSlowQuery(querySql, duration);
    }
  }) as any;

  conn.execute = (async (...args: any[]) => {
    const start = performance.now();
    try {
      return await (connExecute as any)(...args);
    } finally {
      const duration = performance.now() - start;
      const querySql = typeof args[0] === "string" ? args[0] : args[0]?.sql || "";
      logSlowQuery(querySql, duration);
    }
  }) as any;

  return conn;
};

export const db = drizzle(mysqlPool, {
  schema: { ...schema, ...relations },
  mode: "default",
});

// Backward-compatible helper for routers that use getDb()
export function getDb() {
  return db;
}

let probe: Promise<boolean> | null = null;

/**
 * Whether the database stores a row within two seconds. A read is not enough: with a full disk the database still
 * answers every read while no write ever finishes. One probe at a time, so a stuck one is not joined by more.
 */
export async function databaseAnswers(): Promise<boolean> {
  probe ??= mysqlPool
    .query("INSERT INTO `readiness_probes` (`id`, `checked_at`) VALUES (1, UTC_TIMESTAMP()) ON DUPLICATE KEY UPDATE `checked_at` = UTC_TIMESTAMP()")
    .then(() => true, () => false)
    .finally(() => {
      probe = null;
    });
  const limit = new Promise<false>((resolve) => setTimeout(() => resolve(false), 2_000).unref());
  return Promise.race([probe, limit]);
}

let expectedMigrationWhens: number[] | null | undefined;
let migrationsCache: { ready: boolean; checkedAt: number } | null = null;
let migrationsProbe: Promise<boolean> | null = null;

function loadExpectedMigrationWhens(): number[] | null {
  if (expectedMigrationWhens !== undefined) return expectedMigrationWhens;
  const candidates = [
    path.resolve(process.cwd(), "db/migrations/meta/_journal.json"),
    fileURLToPath(new URL("../db/migrations/meta/_journal.json", import.meta.url)),
    fileURLToPath(new URL("../../db/migrations/meta/_journal.json", import.meta.url)),
  ];
  for (const file of candidates) {
    try {
      const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { entries?: Array<{ when?: unknown }> };
      if (!Array.isArray(parsed.entries)) continue;
      expectedMigrationWhens = parsed.entries
        .map((entry) => Number(entry.when))
        .filter((when) => Number.isFinite(when));
      return expectedMigrationWhens;
    } catch {
      // Try next candidate path.
    }
  }
  expectedMigrationWhens = null;
  return null;
}

export function resetMigrationsReadyCache(): void {
  migrationsCache = null;
  expectedMigrationWhens = undefined;
}

/**
 * Whether every migration in `db/migrations/meta/_journal.json` is recorded in `__drizzle_migrations`.
 * Cached briefly so `/ready` probes stay cheap (60s when current, 5s while pending or failing).
 */
export async function migrationsReady(): Promise<boolean> {
  const now = Date.now();
  if (migrationsCache) {
    const ttl = migrationsCache.ready ? 60_000 : 5_000;
    if (now - migrationsCache.checkedAt < ttl) return migrationsCache.ready;
  }
  migrationsProbe ??= (async () => {
    const expected = loadExpectedMigrationWhens();
    if (!expected) return false;
    try {
      const [rows] = await mysqlPool.query<mysql.RowDataPacket[]>(
        "SELECT `hash`, `created_at` FROM `__drizzle_migrations`",
      );
      return areMigrationsCurrent(expected, rows as Array<{ hash?: string | null; created_at: number | string | null }>);
    } catch {
      return false;
    }
  })()
    .then((ready) => {
      migrationsCache = { ready, checkedAt: Date.now() };
      return ready;
    })
    .finally(() => {
      migrationsProbe = null;
    });
  const limit = new Promise<false>((resolve) => setTimeout(() => resolve(false), 2_000).unref());
  return Promise.race([migrationsProbe, limit]);
}

export function getPoolMetrics() {
  const p = (mysqlPool as any).pool;
  return {
    connectionLimit: CONNECTIONS,
    allConnections: p?._allConnections?.length ?? 0,
    freeConnections: p?._freeConnections?.length ?? 0,
    queuedRequests: line.waiting() + (p?._connectionQueue?.length ?? 0),
  };
}

