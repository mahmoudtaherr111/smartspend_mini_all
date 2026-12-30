/**
 * Applies the migrations in `db/migrations` to `DATABASE_URL`: `npm run db:migrate`, and `node dist/migrate.js` in the
 * production image, which the compose file runs before the app starts. It records what it applied as drizzle-kit does.
 *
 * It is written for a database people are using:
 * - A change waits a few seconds for the reads that are running and then steps aside, again and again, so the requests
 *   behind it are never held for longer than that.
 * - On a table of a million rows or more, a change is made only the ways MySQL can make it while people go on saving
 *   (`ALGORITHM=INSTANT`, or `INPLACE, LOCK=NONE`). One that would copy the table is refused before it starts. A
 *   statement that names its own `ALGORITHM` is run as written.
 * - A migration the running release cannot work beside (`db/app-stop.ts`) is applied only with `--app-stopped`. Without
 *   it nothing is changed and the program ends with 3, on which `scripts/vps/update.sh` stops the app and asks again.
 *   A new database has no app on it and needs no word.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as dotenv from "dotenv";
import { readMigrationFiles } from "drizzle-orm/migrator";
import mysql, { type Connection, type RowDataPacket } from "mysql2/promise";
import { appStopRow, needsAppStopped } from "../db/app-stop";
import { mysqlConnectionConfig, type DatabaseConnectionOverrides } from "../db/sign-in";

const MIGRATIONS_DIR = fileURLToPath(new URL("../db/migrations", import.meta.url));

/** MySQL's "this change cannot be made that way": the next way is tried. */
const NOT_THAT_WAY = new Set([1845, 1846, 4092]);
const LOCK_WAIT_TIMEOUT = 1205;

/** What the program ends with when a waiting migration needs the app stopped. */
const NEEDS_APP_STOPPED = 3;

export class AppMustStop extends Error {
  constructor(tags: string[]) {
    super(
      `Nothing was changed: ${tags.join(", ")} changes what the running release reads and writes. ` +
        "Stop every server and job that uses this database, then run it again with --app-stopped. scripts/vps/update.sh does both.",
    );
  }
}

export interface MigrateOptions {
  folder?: string;
  journalTable?: string;
  /** Rows from which a table is changed only while it stays writable. */
  largeRows?: number;
  lockWaitSeconds?: number;
  attempts?: number;
  pauseMs?: number;
  /** The caller's word that no server and no job uses the database. */
  appStopped?: boolean;
  /** Optional separate connection fields so passwords with reserved URL characters need no encoding. */
  connection?: DatabaseConnectionOverrides;
  say?: (line: string) => void;
}

const SHAPE_CHANGE = [
  { pattern: /^ALTER\s+TABLE\s+`?(\w+)`?/i, ways: [", ALGORITHM=INSTANT", ", ALGORITHM=INPLACE, LOCK=NONE"] },
  { pattern: /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+`?\w+`?\s+ON\s+`?(\w+)`?/i, ways: [" ALGORITHM=INPLACE LOCK=NONE"] },
  { pattern: /^DROP\s+INDEX\s+`?\w+`?\s+ON\s+`?(\w+)`?/i, ways: [" ALGORITHM=INPLACE LOCK=NONE"] },
];

async function rowsIn(connection: Connection, table: string): Promise<number> {
  const [rows] = await connection.query<RowDataPacket[]>(
    "SELECT `table_rows` AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
    [table],
  );
  return Number(rows[0]?.n ?? 0);
}

/** The forms of one statement to try, in order: as written, or only the ways that keep a large table writable. */
async function formsOf(connection: Connection, statement: string, largeRows: number): Promise<{ forms: string[]; large?: string }> {
  const code = statement.replace(/^(\s*(--[^\n]*\n|\/\*[\s\S]*?\*\/))*\s*/, "").replace(/;\s*$/, "");
  const change = SHAPE_CHANGE.find((shape) => shape.pattern.test(code));
  if (!change || /\bALGORITHM\s*=/i.test(code)) return { forms: [statement] };
  const table = change.pattern.exec(code)![1];
  const rows = await rowsIn(connection, table);
  if (rows < largeRows) return { forms: [statement] };
  return { forms: change.ways.map((way) => code + way), large: `${table} (about ${rows} rows)` };
}

async function apply(connection: Connection, statement: string, options: Required<MigrateOptions>): Promise<void> {
  const { forms, large } = await formsOf(connection, statement, options.largeRows);
  for (let form = 0; form < forms.length; form++) {
    for (let attempt = 1; ; attempt++) {
      try {
        await connection.query(forms[form]);
        return;
      } catch (error) {
        const errno = (error as { errno?: number }).errno ?? 0;
        if (errno === LOCK_WAIT_TIMEOUT && attempt < options.attempts) {
          options.say(`  waiting for the reads that are running (attempt ${attempt} of ${options.attempts})`);
          await new Promise((resolve) => setTimeout(resolve, options.pauseMs));
          continue;
        }
        if (large && NOT_THAT_WAY.has(errno)) break;
        throw error;
      }
    }
  }
  throw new Error(
    `Refused: this change copies the table ${large} while nobody can save to it. ` +
      "Make it with an online schema tool (gh-ost), or write ALGORITHM=COPY in the migration and run it with the app stopped.",
  );
}

/** Applies what the database has not recorded yet and returns how many migrations that was. */
export async function migrate(url: string, chosen: MigrateOptions = {}): Promise<number> {
  const options: Required<MigrateOptions> = {
    folder: MIGRATIONS_DIR,
    journalTable: "__drizzle_migrations",
    largeRows: 1_000_000,
    lockWaitSeconds: 5,
    attempts: 60,
    pauseMs: 2_000,
    appStopped: false,
    connection: {},
    say: (line) => console.log(line),
    ...chosen,
  };
  const journal = `\`${options.journalTable}\``;
  const connection = await mysql.createConnection({ ...mysqlConnectionConfig(url, options.connection), charset: "utf8mb4" });
  try {
    const [lock] = await connection.query<RowDataPacket[]>("SELECT GET_LOCK('smartspend:migrate', 0) AS held");
    if (Number(lock[0]?.held) !== 1) throw new Error("Another migration is running on this database.");
    await connection.query(`SET SESSION lock_wait_timeout = ${Math.max(1, Math.floor(options.lockWaitSeconds))}`);
    await connection.query("SET SESSION information_schema_stats_expiry = 0");
    await connection.query(`CREATE TABLE IF NOT EXISTS ${journal} (id serial primary key, hash text not null, created_at bigint)`);

    const [recorded] = await connection.query<RowDataPacket[]>(`SELECT MAX(created_at) AS last FROM ${journal}`);
    const last = recorded[0]?.last == null ? null : Number(recorded[0].last);
    if (last === null) {
      const [tables] = await connection.query<RowDataPacket[]>(
        "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name <> ?",
        [options.journalTable],
      );
      if (Number(tables[0]?.n) > 0) {
        throw new Error("This database has tables but no record of its migrations. Run `npm run db:doctor` on it first.");
      }
    }

    const migrations = readMigrationFiles({ migrationsFolder: options.folder });
    const tags = fs.readFileSync(path.join(options.folder, "meta", "_journal.json"), "utf8");
    const names = (JSON.parse(tags) as { entries: Array<{ tag: string }> }).entries.map((entry) => entry.tag);
    const waiting = migrations
      .map((migration, index) => ({ ...migration, name: names[index], stops: needsAppStopped(migration.sql.join("\n")) }))
      .filter((migration) => last === null || migration.folderMillis > last);
    const stops = waiting.filter((migration) => migration.stops).map((migration) => migration.name);
    if (last !== null && stops.length && !options.appStopped) throw new AppMustStop(stops);

    for (const migration of waiting) {
      options.say(`Applying ${migration.name}`);
      if (migration.stops) {
        const row = appStopRow(migration.name);
        await connection.query(`DELETE FROM ${journal} WHERE hash = ? AND created_at IS NULL`, [row]);
        await connection.query(`INSERT INTO ${journal} (hash, created_at) VALUES (?, NULL)`, [row]);
      }
      for (const statement of migration.sql) {
        if (statement.trim()) await apply(connection, statement.trim(), options);
      }
      await connection.query(`INSERT INTO ${journal} (hash, created_at) VALUES (?, ?)`, [migration.hash, migration.folderMillis]);
    }
    options.say(waiting.length ? `Done: ${waiting.length} migrations applied.` : "Nothing to apply.");
    return waiting.length;
  } finally {
    await connection.end();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  dotenv.config();
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error("DATABASE_URL is not set.");
    process.exit(1);
  }
  const largeRows = Number(process.env.MIGRATE_LARGE_TABLE_ROWS);
  const appStopped = process.argv.includes("--app-stopped");
  const connection: DatabaseConnectionOverrides = {
    ...(process.env.DB_HOST !== undefined ? { host: process.env.DB_HOST } : {}),
    ...(process.env.DB_PORT !== undefined ? { port: process.env.DB_PORT } : {}),
    ...(process.env.DB_USER !== undefined ? { user: process.env.DB_USER } : {}),
    ...(process.env.DB_PASSWORD !== undefined ? { password: process.env.DB_PASSWORD } : {}),
    ...(process.env.DB_NAME !== undefined ? { database: process.env.DB_NAME } : {}),
  };
  migrate(url, { appStopped, connection, ...(largeRows > 0 ? { largeRows } : {}) }).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(error instanceof AppMustStop ? NEEDS_APP_STOPPED : 1);
  });
}
