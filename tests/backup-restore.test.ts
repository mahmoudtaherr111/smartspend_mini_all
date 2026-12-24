// The copies of the database: only a whole one is ever restored, it comes back into an empty database that is switched
// in when it checks out, what left the server is what gets reported as fresh, and an old or missing copy is said aloud.
//
// Needs a MySQL 8 container, bash, openssl and rclone:
//   RUN_BACKUP_INTEGRATION=1 MYSQL_CONTAINER=<name> MYSQL_ROOT_PASSWORD=<password> BACKUP_TEST_DB=<throwaway prefix> \
//     npx vitest run tests/backup-restore.test.ts
// It creates and drops databases whose names start with BACKUP_TEST_DB and nothing else.
import { execFile, execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);
const BASH = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const container = process.env.MYSQL_CONTAINER ?? "";
const password = process.env.MYSQL_ROOT_PASSWORD ?? "";
const database = `${process.env.BACKUP_TEST_DB ?? "smartspend_backup_test"}_copies`;

const slashes = (file: string) => file.replaceAll("\\", "/");

describe.skipIf(!process.env.RUN_BACKUP_INTEGRATION)("backups", () => {
  let root: string;
  let backups: string;
  let remote: string;
  let env: NodeJS.ProcessEnv;

  const sql = (statement: string, inDatabase = database) =>
    execFileSync("docker", ["exec", "-i", "-e", `MYSQL_PWD=${password}`, container, "mysql", "-uroot", "-N", "-B", inDatabase], {
      input: statement,
      encoding: "utf8",
    }).trim();

  const script = async (name: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}, through?: string) => {
    try {
      const command = [...(through ? [slashes(through)] : []), `scripts/vps/${name}`, ...args];
      const running = run(BASH, command, { env: { ...env, ...extra } });
      running.child.stdin?.end();
      const { stdout, stderr } = await running;
      return { ok: true, output: stdout + stderr };
    } catch (error) {
      const failed = error as { stdout?: string; stderr?: string };
      return { ok: false, output: `${failed.stdout}${failed.stderr}` };
    }
  };

  const fulls = () => (fs.existsSync(path.join(backups, "full")) ? fs.readdirSync(path.join(backups, "full")) : []);

  const databasesOfTheTest = () =>
    sql(`SELECT schema_name FROM information_schema.schemata WHERE schema_name LIKE '${database.replaceAll("_", "\\\\_")}%'`)
      .split("\n")
      .filter(Boolean);

  // Stands for mysqlbinlog, which the MySQL image does not carry: it writes down what it was asked and plays one row.
  const replaying = () => {
    const replayer = path.join(root, "mysqlbinlog");
    const asked = slashes(path.join(root, "asked"));
    fs.writeFileSync(replayer, `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > "${asked}"\necho "INSERT INTO expenses (note) VALUES ('replayed');"\n`, { mode: 0o755 });
    return { MYSQLBINLOG: slashes(replayer) };
  };

  const reachedMoment = () => {
    const mark = fs.readdirSync(path.join(backups, "binlog"), { recursive: true }).map(String).find((name) => name.endsWith(".sha256"))!;
    const reached = Number(fs.readFileSync(path.join(backups, "binlog", mark), "utf8").split(" ")[0]);
    return new Date(reached * 1000).toISOString().slice(0, 19).replace("T", " ");
  };

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "backups-"));
    backups = path.join(root, "local");
    remote = path.join(root, "remote");
    const { publicKey, privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      publicKeyEncoding: { type: "spki", format: "pem" },
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
    });
    fs.writeFileSync(path.join(root, "backup.pub"), publicKey);
    fs.writeFileSync(path.join(root, "backup-private.pem"), privateKey);
    env = {
      ...process.env,
      ENV_FILE: "/dev/null",
      DB_HOST: "",
      MYSQL_DATABASE: database,
      MYSQL_PWD: password,
      BACKUP_DIR: slashes(backups),
      BACKUP_REMOTE: slashes(remote),
      BACKUP_PUBLIC_KEY_FILE: slashes(path.join(root, "backup.pub")),
      BACKUP_PRIVATE_KEY_FILE: slashes(path.join(root, "backup-private.pem")),
      // The containers of a real installation on this machine are none of the test's business.
      APP_CONTAINERS: "",
      // Nor is how full this machine's disk is.
      DISK_FULL_PERCENT: "101",
    };
    sql(`DROP DATABASE IF EXISTS \`${database}\`; CREATE DATABASE \`${database}\``, "mysql");
    sql(
      "CREATE TABLE `expenses` (`id` int AUTO_INCREMENT PRIMARY KEY, `note` varchar(100)) ; " +
        "CREATE TABLE `scheduled_job_runs` (`started_at` datetime NOT NULL); " +
        "INSERT INTO `expenses` (`note`) VALUES ('قهوة'), ('bus'), ('bread')",
    );
    // A fresh log, so copying the binary logs does not copy everything this server ever did.
    sql("FLUSH BINARY LOGS", "mysql");
  });

  afterAll(() => {
    for (const name of databasesOfTheTest()) sql(`DROP DATABASE \`${name}\``, "mysql");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("leaves nothing a restore accepts when the dump dies half way", async () => {
    const bin = path.join(root, "bin");
    fs.mkdirSync(bin);
    // A docker whose dump stops after 600 bytes, as when the connection is lost.
    const docker = execFileSync(BASH, ["-c", "command -v docker"], { encoding: "utf8" }).trim();
    fs.writeFileSync(
      path.join(bin, "docker"),
      `#!/usr/bin/env bash\ncase " $* " in *" mysqldump "*) "${docker}" "$@" | head -c 600; exit 3 ;; esac\nexec "${docker}" "$@"\n`,
      { mode: 0o755 },
    );
    // Put first from inside the shell: a login puts its own folders ahead of whatever it is given.
    fs.writeFileSync(path.join(root, "with-shim.sh"), `PATH="$(cd "${slashes(bin)}" && pwd):$PATH" exec bash "$@"\n`);
    const taken = await script("backup.sh", ["full"], {}, path.join(root, "with-shim.sh"));
    expect(taken.ok).toBe(false);
    expect(fulls()).toEqual([]);
    expect(fs.readdirSync(path.join(backups, ".work"))).toEqual([]);
    const restored = await script("restore.sh", ["--yes"]);
    expect(restored.ok).toBe(false);
    expect(restored.output).toContain("no whole full backup");
  }, 300_000);

  it("takes a sealed full and the changes after it, and reports only what left the server", async () => {
    expect((await script("backup.sh", ["full"])).output).toContain("is whole");
    const [stamp] = fulls();
    const manifest = fs.readFileSync(path.join(backups, "full", stamp, "manifest"), "utf8");
    expect(manifest).toContain("count.expenses=3");
    expect(manifest).toMatch(/binlog_file=\S+\nbinlog_pos=\d+/);
    // Sealed: neither a gzip file nor readable text.
    const sealed = fs.readFileSync(path.join(backups, "full", stamp, "db.sql.gz.enc"));
    expect(sealed.subarray(0, 8).toString()).toBe("Salted__");

    sql("INSERT INTO `expenses` (`note`) VALUES ('after the full')");
    const shipped = await script("backup.sh", ["binlogs"]);
    expect(shipped.output).toContain("copied");

    const copied = await script("offsite.sh", ["once"]);
    expect(copied.ok, copied.output).toBe(true);
    const status = fs.readFileSync(path.join(backups, "status", "offsite"), "utf8");
    expect(Number(/full_epoch=(\d+)/.exec(status)![1])).toBe(Number(/created_epoch=(\d+)/.exec(manifest)![1]));
    expect(Number(/binlog_epoch=(\d+)/.exec(status)![1])).toBeGreaterThan(0);
    expect(fs.existsSync(path.join(remote, "full", stamp, "manifest"))).toBe(true);
  }, 180_000);

  it("drills: loads the copy beside the live data, checks it and drops it", async () => {
    const drill = await script("restore.sh", ["--drill"]);
    expect(drill.ok, drill.output).toBe(true);
    expect(drill.output).toContain("Drill passed");
    expect(databasesOfTheTest()).toEqual([database]);
  }, 300_000);

  it("fetches only what a new machine needs from off the server, and restores it", async () => {
    const elsewhere = path.join(root, "new-machine");
    const old = path.join(remote, "full", "20000101T000000Z");
    fs.mkdirSync(old, { recursive: true });
    fs.writeFileSync(path.join(old, "manifest"), "stamp=20000101T000000Z\n");
    const moment = reachedMoment();
    const drill = await script("restore.sh", ["--from-remote", "--drill", "--until", moment], { BACKUP_DIR: slashes(elsewhere), ...replaying() });
    expect(drill.ok, drill.output).toBe(true);
    expect(fs.readdirSync(path.join(elsewhere, "full"))).toEqual(fulls());
    expect(fs.readdirSync(path.join(elsewhere, "binlog"), { recursive: true }).map(String).filter((name) => name.endsWith(".sha256"))).toHaveLength(1);
    fs.rmSync(old, { recursive: true });
  }, 300_000);

  it("refuses a file that is not the one written", async () => {
    const file = path.join(backups, "full", fulls()[0], "db.sql.gz.enc");
    const whole = fs.readFileSync(file);
    fs.writeFileSync(file, whole.subarray(0, whole.length - 16));
    const restored = await script("restore.sh", ["--yes"]);
    fs.writeFileSync(file, whole);
    expect(restored.ok).toBe(false);
    expect(restored.output).toContain("checksum mismatch");
    expect(sql("SELECT COUNT(*) FROM `expenses`")).toBe("4");
  }, 180_000);

  it("replays the changes up to the moment asked for, and says when the copies do not reach it", async () => {
    const extra = replaying();

    const later = new Date(Date.now() + 3_600_000).toISOString().slice(0, 19).replace("T", " ");
    const beyond = await script("restore.sh", ["--drill", "--until", later], extra);
    expect(beyond.ok).toBe(false);
    expect(beyond.output).toContain("the copies reach only");

    const moment = reachedMoment();
    const replayed = await script("restore.sh", ["--drill", "--until", moment], extra);
    expect(replayed.ok, replayed.output).toBe(true);
    const args = fs.readFileSync(path.join(root, "asked"), "utf8").split("\n").filter(Boolean);
    expect(args).toContain(`--stop-datetime=${moment}`);
    expect(args.some((arg) => arg.startsWith("--start-position="))).toBe(true);
    expect(args.some((arg) => arg.startsWith(`--rewrite-db=${database}->${database}_restore_`))).toBe(true);
    expect(args.filter((arg) => /binlog\.\d+$/.test(arg))).toHaveLength(1);
  }, 300_000);

  it("switches the whole database in one step and keeps what was there", async () => {
    sql("DELETE FROM `expenses`; CREATE TABLE `added_by_a_later_release` (`id` int PRIMARY KEY)");
    const restored = await script("restore.sh", ["--yes"]);
    expect(restored.ok, restored.output).toBe(true);
    expect(sql("SELECT `note` FROM `expenses` ORDER BY `id`").split("\n")).toEqual(["قهوة", "bus", "bread"]);
    expect(sql("SHOW TABLES").split("\n").sort()).toEqual(["expenses", "scheduled_job_runs"]);
    const old = databasesOfTheTest().filter((name) => name !== database);
    expect(old).toHaveLength(1);
    expect(sql("SHOW TABLES", old[0]).split("\n")).toContain("added_by_a_later_release");
    expect(fs.existsSync(path.join(backups, ".work", "full-now"))).toBe(true);
  }, 300_000);

  it("says aloud that the copies are old, once an hour, and is silent only when all is well", async () => {
    const calls: string[] = [];
    const server = http.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        calls.push(`${request.url} ${body}`);
        response.writeHead(200).end("ok");
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const watching = {
      ALERT_WEBHOOK_URL: `${url}/alert`,
      HEARTBEAT_URL: `${url}/beat`,
      APP_READY_URL: `${url}/ready`,
      WORKER_HEALTH_URL: `${url}/worker`,
      CERT_ADDRESS: "",
      DISK_PATH: slashes(root),
      DISK_ALERT_PERCENT: "101",
      DISK_FULL_PERCENT: "101",
      BACKUP_DISK_RESERVE_GB: "0",
    };
    const now = Math.floor(Date.now() / 1000);
    const status = (full: number) =>
      fs.writeFileSync(path.join(backups, "status", "offsite"), `checked_epoch=${now}\nfull_epoch=${full}\nbinlog_epoch=${now}\n`);
    sql("INSERT INTO `scheduled_job_runs` VALUES (UTC_TIMESTAMP())");
    try {
      status(now);
      await script("watch.sh", [], watching);
      expect(calls.filter((call) => call.startsWith("/beat"))).toHaveLength(1);
      expect(calls.filter((call) => call.startsWith("/alert"))).toHaveLength(0);

      calls.length = 0;
      status(now - 100_000);
      await script("watch.sh", [], watching);
      await script("watch.sh", [], watching);
      expect(calls.filter((call) => call.startsWith("/beat"))).toHaveLength(0);
      expect(calls.filter((call) => call.startsWith("/alert"))).toHaveLength(1);
      expect(calls[0]).toContain("آخر نسخة كاملة");

      calls.length = 0;
      status(now);
      await script("watch.sh", [], { ...watching, DISK_ALERT_PERCENT: "1" });
      expect(calls.filter((call) => call.includes("الديسك"))).toHaveLength(1);
    } finally {
      await new Promise<void>((resolve) => void server.close(() => resolve()));
    }
  }, 300_000);
});
