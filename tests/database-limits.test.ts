// A database that stops finishing writes (a full disk, a lock nobody lets go of) must answer people, not leave every
// screen waiting: a save is given up on, reads go on, and the connections come back when the database does.
import mysql from "mysql2/promise";
import { drizzle } from "drizzle-orm/mysql2";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DatabaseBusyError, isDatabaseBusy, limitPool } from "../api/queries/limits";

const url = process.env.DATABASE_URL ?? "";

describe.skipIf(!process.env.RUN_DB_INTEGRATION)("limits on a database that does not finish", () => {
  let other: mysql.Connection;
  let pool: mysql.Pool;

  beforeAll(async () => {
    other = await mysql.createConnection(url);
    await other.query("DROP TABLE IF EXISTS `limit_probe_rows`, `limit_probe_free`");
    await other.query("CREATE TABLE `limit_probe_rows` (`id` int PRIMARY KEY, `value` int NOT NULL)");
    await other.query("CREATE TABLE `limit_probe_free` (`id` int PRIMARY KEY)");
    await other.query("INSERT INTO `limit_probe_rows` VALUES (1, 0), (2, 0)");
    pool = mysql.createPool({ uri: url, connectionLimit: 3 });
    limitPool(pool as never, { connections: 3, readsPerAccount: 3, writers: 2, waitMs: 700, statementMs: 500 });
  });

  afterAll(async () => {
    await other.query("ROLLBACK");
    await other.query("DROP TABLE IF EXISTS `limit_probe_rows`, `limit_probe_free`");
    await other.end();
    await pool.end();
  });

  const value = async (id: number) => {
    const [rows] = await other.query("SELECT `value` FROM `limit_probe_rows` WHERE `id` = ?", [id]);
    return (rows as Array<{ value: number }>)[0].value;
  };

  it("gives up on stuck saves within the limit while reads go on, and recovers", async () => {
    await other.query("BEGIN");
    await other.query("UPDATE `limit_probe_rows` SET `value` = 100");

    const started = Date.now();
    const saves = [1, 2, 1, 2].map((id) => pool.query("UPDATE `limit_probe_rows` SET `value` = `value` + 1 WHERE `id` = ?", [id]));
    const outcomes = await Promise.allSettled(saves);
    expect(Date.now() - started).toBeLessThan(2_500);
    for (const outcome of outcomes) {
      expect(outcome.status).toBe("rejected");
      expect((outcome as PromiseRejectedResult).reason).toBeInstanceOf(DatabaseBusyError);
    }

    // Two connections are stuck; the third is not a writer's to take.
    const [rows] = await pool.query("SELECT COUNT(*) AS n FROM `limit_probe_free`");
    expect((rows as Array<{ n: number }>)[0].n).toBe(0);

    await other.query("ROLLBACK");
    await new Promise((resolve) => setTimeout(resolve, 500));
    // Giving up did not cancel: the two that had reached the database still happened, so none is told as "not saved".
    expect([await value(1), await value(2)]).toEqual([1, 1]);
    await expect(pool.query("UPDATE `limit_probe_rows` SET `value` = 7 WHERE `id` = 2")).resolves.toBeDefined();
    expect(await value(2)).toBe(7);
  });

  it("rolls a transaction back when one of its statements is given up on", async () => {
    await other.query("UPDATE `limit_probe_rows` SET `value` = 0");
    await other.query("BEGIN");
    await other.query("SELECT * FROM `limit_probe_rows` WHERE `id` = 2 FOR UPDATE");
    const db = drizzle(pool);

    const failure = await db
      .transaction(async (tx) => {
        await tx.execute(sql`UPDATE limit_probe_rows SET value = 1 WHERE id = 1`);
        await tx.execute(sql`UPDATE limit_probe_rows SET value = 1 WHERE id = 2`);
      })
      .then(() => null, (error: unknown) => error);
    expect(isDatabaseBusy(failure)).toBe(true);

    await other.query("ROLLBACK");
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect([await value(1), await value(2)]).toEqual([0, 0]);
    // Its connection holds nothing and is back in the pool: the row it wrote is free, and all three answer at once.
    await other.query("SET SESSION innodb_lock_wait_timeout = 1");
    await expect(other.query("UPDATE `limit_probe_rows` SET `value` = 2 WHERE `id` = 1")).resolves.toBeDefined();
    const threads = await Promise.all([1, 2, 3].map(() => pool.query("SELECT CONNECTION_ID() AS id, SLEEP(0.1)")));
    expect(new Set(threads.map(([rows]) => (rows as Array<{ id: number }>)[0].id)).size).toBe(3);
  });

  it("answers a caller that waits too long for a connection", async () => {
    const held = await Promise.all([pool.getConnection(), pool.getConnection()]);
    const started = Date.now();
    await expect(pool.getConnection()).rejects.toBeInstanceOf(DatabaseBusyError);
    expect(Date.now() - started).toBeLessThan(2_000);
    held.forEach((connection) => connection.release());
    const again = await pool.getConnection();
    again.release();
  });
});
