import { drizzle } from "drizzle-orm/mysql2";
import mysql from "mysql2/promise";
import * as schema from "../../db/schema";
import * as relations from "../../db/relations";
import { withPasswordSignIn } from "../../db/sign-in";
import { env } from "../lib/env";
import { hideQueryValuesFromConsole } from "../lib/log";

// A failed query carries every value it was writing; printing one must not print them (golden rule 10).
hideQueryValuesFromConsole();

export const mysqlPool = mysql.createPool({
  uri: withPasswordSignIn(env.DATABASE_URL),
  charset: "utf8mb4",
  waitForConnections: true,
  connectionLimit: env.NODE_ENV === "production" ? 30 : 10,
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
    uri: withPasswordSignIn(env.DATABASE_URL),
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

/** Whether the database answers within two seconds. */
export async function databaseAnswers(): Promise<boolean> {
  const limit = new Promise<false>((resolve) => setTimeout(() => resolve(false), 2_000).unref());
  return Promise.race([mysqlPool.query("SELECT 1").then(() => true, () => false), limit]);
}

export function getPoolMetrics() {
  const p = (mysqlPool as any).pool;
  return {
    connectionLimit: env.NODE_ENV === "production" ? 30 : 10,
    allConnections: p?._allConnections?.length ?? 0,
    freeConnections: p?._freeConnections?.length ?? 0,
    queuedRequests: p?._connectionQueue?.length ?? 0,
  };
}

