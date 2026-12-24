/**
 * What the pool promises on a real MySQL: it signs in after a restart, and a read has an end. Needs a MySQL database
 * whose user may run FLUSH PRIVILEGES (CI's does): npm run test:db (docs/guides/testing.md).
 */
import mysql from "mysql2/promise";
import { afterAll, describe, expect, it } from "vitest";
import { env } from "../api/lib/env";
import { databaseAnswers, jobLockConnections, mysqlPool } from "../api/queries/connection";

describe.runIf(process.env.RUN_DB_INTEGRATION === "1")("the database pool", () => {
  afterAll(() => Promise.all([mysqlPool.end(), jobLockConnections().end()]));

  it("signs in while MySQL's memory of passwords is empty, as after any restart", async () => {
    // FLUSH PRIVILEGES empties the caching_sha2_password cache, which a restart does too.
    const first = await mysqlPool.getConnection();
    await first.query("FLUSH PRIVILEGES");
    // The first connection is still taken, so the pool has to sign in again; the locks' pool opens its first one.
    await expect(mysqlPool.query("SELECT 1")).resolves.toBeDefined();
    await first.query("FLUSH PRIVILEGES");
    await expect(jobLockConnections().query("SELECT 1")).resolves.toBeDefined();
    first.release();
    expect(await databaseAnswers()).toBe(true);
  });

  it("ends a read at the limit and leaves writes alone", async () => {
    const connection = await mysqlPool.getConnection();
    try {
      const [rows] = await connection.query("SELECT @@SESSION.max_execution_time AS ms");
      expect(rows).toMatchObject([{ ms: env.DB_READ_TIMEOUT_MS }]);
      await connection.query("SET SESSION max_execution_time = 200");
      const started = Date.now();
      await expect(
        connection.query("SELECT COUNT(*) FROM information_schema.columns a, information_schema.columns b, information_schema.columns c"),
      ).rejects.toMatchObject({ errno: 3024 });
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      connection.destroy();
    }
  });

  it("is not ready while the database reads but cannot store", async () => {
    const other = await mysql.createConnection(env.DATABASE_URL);
    try {
      await other.query("LOCK TABLES `readiness_probes` READ");
      await expect(mysqlPool.query("SELECT 1")).resolves.toBeDefined();
      const started = Date.now();
      expect(await databaseAnswers()).toBe(false);
      expect(Date.now() - started).toBeLessThan(3_000);
      await other.query("UNLOCK TABLES");
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(await databaseAnswers()).toBe(true);
    } finally {
      await other.end();
    }
  });
});
