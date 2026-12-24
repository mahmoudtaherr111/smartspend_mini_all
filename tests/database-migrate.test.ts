// A change to a table people are saving into must not stop them: it steps aside for the reads in front of it, and on a
// large table it is made only the ways MySQL can make while writes go on.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import mysql from "mysql2/promise";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { needsAppStopped } from "../db/app-stop";
import { AppMustStop, migrate, type MigrateOptions } from "../scripts/db-migrate";

const url = process.env.DATABASE_URL ?? "";
const JOURNAL = "__migrate_probe_journal";

it("the migration that moves what an entry is out of its metadata needs the app stopped", () => {
  const text = (tag: string) => fs.readFileSync(`db/migrations/${tag}.sql`, "utf8");
  expect(needsAppStopped(text("0072_ledger_movement_columns"))).toBe(true);
  expect(needsAppStopped(text("0069_people_and_debts"))).toBe(false);
});

describe.skipIf(!process.env.RUN_DB_INTEGRATION)("applying migrations to a database in use", () => {
  let other: mysql.Connection;
  const folders: string[] = [];
  let when = 1;

  /** A migrations folder holding one migration newer than every one made before. */
  function migration(statements: string): MigrateOptions {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-"));
    folders.push(folder);
    fs.mkdirSync(path.join(folder, "meta"));
    fs.writeFileSync(path.join(folder, "meta", "_journal.json"), JSON.stringify({ entries: [{ idx: 0, tag: "0000_probe", when: ++when, breakpoints: true }] }));
    fs.writeFileSync(path.join(folder, "0000_probe.sql"), statements);
    return { folder, journalTable: JOURNAL, say: () => {} };
  }

  const columns = async () => {
    const [rows] = await other.query("SHOW COLUMNS FROM `migrate_probe`");
    return (rows as Array<{ Field: string; Type: string }>).map((row) => `${row.Field} ${row.Type}`);
  };

  beforeAll(async () => {
    other = await mysql.createConnection(url);
    await other.query(`DROP TABLE IF EXISTS \`migrate_probe\`, \`${JOURNAL}\``);
    await other.query("CREATE TABLE `migrate_probe` (`id` int PRIMARY KEY, `value` int NOT NULL)");
    await other.query("INSERT INTO `migrate_probe` VALUES (1, 1), (2, 2), (3, 3)");
  });

  afterAll(async () => {
    await other.query(`DROP TABLE IF EXISTS \`migrate_probe\`, \`${JOURNAL}\``);
    await other.end();
    for (const folder of folders) fs.rmSync(folder, { recursive: true, force: true });
  });

  it("refuses a database that has tables and no record of its migrations", async () => {
    await expect(migrate(url, migration("SELECT 1"))).rejects.toThrow("db:doctor");
    await other.query(`INSERT INTO \`${JOURNAL}\` (hash, created_at) VALUES ('start', 0)`);
  });

  it("never holds other readers behind a long read for more than its wait", async () => {
    const reader = await mysql.createConnection(url);
    await reader.query("BEGIN");
    await reader.query("SELECT * FROM `migrate_probe`");
    let longest = 0;
    let watching = true;
    const readers = (async () => {
      while (watching) {
        const started = Date.now();
        await other.query("SELECT COUNT(*) FROM `migrate_probe`");
        longest = Math.max(longest, Date.now() - started);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    })();
    const running = migrate(url, { ...migration("ALTER TABLE `migrate_probe` ADD `note` int;"), lockWaitSeconds: 1, pauseMs: 700 });
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(await columns()).not.toContain("note int");
    await reader.query("COMMIT");
    await expect(running).resolves.toBe(1);
    watching = false;
    await readers;
    await reader.end();
    expect(await columns()).toContain("note int");
    expect(longest).toBeLessThan(2_000);
  }, 30_000);

  it("changes nothing until told the app is stopped, when a migration needs it, and leaves its name in the database", async () => {
    const stops = async () => {
      const [rows] = await other.query(`SELECT hash FROM \`${JOURNAL}\` WHERE created_at IS NULL`);
      return (rows as Array<{ hash: string }>).map((row) => row.hash);
    };
    const failing = migration("-- needs: app stopped\nALTER TABLE `migrate_probe` ADD `kind` int;\n--> statement-breakpoint\nSELECT * FROM `migrate_probe_missing`;");
    await expect(migrate(url, failing)).rejects.toBeInstanceOf(AppMustStop);
    expect(await columns()).not.toContain("kind int");
    expect(await stops()).toEqual([]);

    // One that stopped part way is named as well: the older release must not run on what it left.
    await expect(migrate(url, { ...failing, appStopped: true })).rejects.toThrow("migrate_probe_missing");
    expect(await stops()).toEqual(["app-stopped:0000_probe"]);

    const whole = migration("-- needs: app stopped\nALTER TABLE `migrate_probe` DROP `kind`;");
    await expect(migrate(url, { ...whole, appStopped: true })).resolves.toBe(1);
    await expect(migrate(url, whole)).resolves.toBe(0);
    expect(await stops()).toEqual(["app-stopped:0000_probe"]);
  });

  it("refuses to copy a large table, and records nothing", async () => {
    const [before] = await other.query(`SELECT COUNT(*) AS n FROM \`${JOURNAL}\``);
    await expect(
      migrate(url, { ...migration("ALTER TABLE `migrate_probe` MODIFY `value` bigint NOT NULL;"), largeRows: 2 }),
    ).rejects.toThrow("copies the table migrate_probe");
    expect(await columns()).toContain("value int");
    const [after] = await other.query(`SELECT COUNT(*) AS n FROM \`${JOURNAL}\``);
    expect(after).toEqual(before);
  });

  it("makes the changes a large table can take while it is written to, and a copy only when asked by name", async () => {
    const options = migration(
      [
        "ALTER TABLE `migrate_probe` ADD `extra` int;",
        "CREATE INDEX `migrate_probe_value` ON `migrate_probe` (`value`);",
        "DROP INDEX `migrate_probe_value` ON `migrate_probe`;",
        "ALTER TABLE `migrate_probe` MODIFY `value` bigint NOT NULL, ALGORITHM=COPY;",
      ].join("\n--> statement-breakpoint\n"),
    );
    await expect(migrate(url, { ...options, largeRows: 2 })).resolves.toBe(1);
    expect(await columns()).toEqual(expect.arrayContaining(["extra int", "value bigint"]));
    await expect(migrate(url, options)).resolves.toBe(0);
  });
});
