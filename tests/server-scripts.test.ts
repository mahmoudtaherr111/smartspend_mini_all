// The server's own scripts when something goes wrong: an update whose migration fails, a full backup that cannot be
// taken, a restore that refuses the copy. MySQL, Docker, rclone and the webhook are stand-ins that write down what
// they were asked, so this needs only bash and openssl.
import { execFile } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const run = promisify(execFile);
const BASH = process.platform === "win32" ? "C:/Program Files/Git/bin/bash.exe" : "bash";
const slashes = (file: string) => file.replaceAll("\\", "/");

let root: string;
let backups: string;
let env: NodeJS.ProcessEnv;

const at = (...parts: string[]) => path.join(root, ...parts);
const read = (name: string) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), "utf8") : "");
const lines = (name: string) => read(name).split("\n").filter(Boolean);

/** A command of this name that runs before the real one: `$STAND` is the test's folder. */
function standIn(name: string, body: string) {
  fs.mkdirSync(at("bin"), { recursive: true });
  fs.writeFileSync(at("bin", name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
}

async function bash(script: string, args: string[] = [], extra: NodeJS.ProcessEnv = {}) {
  // The stand-ins go first from inside the shell: Git's bash puts its own folders ahead of whatever it is given.
  fs.writeFileSync(at("with-stand-ins.sh"), `PATH="$(cd "${slashes(at("bin"))}" && pwd):$PATH" exec bash "$@"\n`);
  try {
    const running = run(BASH, [slashes(at("with-stand-ins.sh")), script, ...args], { env: { ...env, ...extra }, timeout: 200_000 });
    running.child.stdin?.end();
    const { stdout, stderr } = await running;
    return { ok: true, output: stdout + stderr };
  } catch (error) {
    const failed = error as { stdout?: string; stderr?: string };
    return { ok: false, output: `${failed.stdout}${failed.stderr}` };
  }
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "server-scripts-"));
  backups = at("backups");
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });
  fs.writeFileSync(at("backup.pub"), publicKey);
  fs.writeFileSync(at("backup-private.pem"), privateKey);
  env = {
    ...process.env,
    STAND: slashes(root),
    ENV_FILE: "/dev/null",
    DB_HOST: "db",
    MYSQL_DATABASE: "money",
    MYSQL_PWD: "stand-in",
    BACKUP_DIR: slashes(backups),
    BACKUP_PUBLIC_KEY_FILE: slashes(at("backup.pub")),
    BACKUP_PRIVATE_KEY_FILE: slashes(at("backup-private.pem")),
    DISK_FULL_PERCENT: "101",
  };
  // A database of one table: 1000 rows live, and RESTORED_ROWS in the copy loaded beside it.
  standIn(
    "mysql",
    `sql="$(cat)"
case "$sql" in
  *"'count.expenses'"*_restore_*) printf 'count.expenses\\t%s\\n' "\${RESTORED_ROWS:-1000}" ;;
  *"'count.expenses'"*) printf 'count.expenses\\t1000\\n' ;;
  *"SELECT table_name FROM"*) echo expenses ;;
  *server_uuid*) echo uuid-1 ;;
  *data_length*) echo 1000000 ;;
  *"table_name = '__drizzle_migrations'"*) echo 1 ;;
  *app-stopped:*) [ -z "\${CROSSED:-}" ] || echo "$CROSSED" ;;
  *"SELECT COUNT(*)"*) echo 0 ;;
esac`,
  );
  standIn(
    "mysqldump",
    `sleep 2
date +%s >"$STAND/dumped-at"
echo "-- CHANGE REPLICATION SOURCE TO SOURCE_LOG_FILE='binlog.000001', SOURCE_LOG_POS=4;"
echo "-- Dump completed on today"`,
  );
  standIn("curl", `cat >>"$STAND/sent" 2>/dev/null; echo >>"$STAND/sent"`);
  standIn(
    "docker",
    `echo "$*" >>"$STAND/docker"
case "$*" in
  "ps -a"*) printf 'smartspend-app\\nsmartspend-worker\\nsmartspend-ops\\n' ;;
  *" ps -q app worker") echo a-running-container ;;
  *"config --services") printf 'app\\nworker\\n' ;;
  "image inspect"*) [ "\${IMAGE_CACHED:-0}" = 1 ] ;;
  *"dist/db-doctor.js"*)
    [ -n "\${DOCTOR_OUT:-}" ] && printf '%s\\n' "$DOCTOR_OUT"
    exit "\${DOCTOR_EXIT:-0}"
    ;;
  *"run --rm --no-deps migrate") exit "\${MIGRATION_EXIT:-0}" ;;
  *"dist/migrate.js --app-stopped") exit "\${STOPPED_MIGRATION_EXIT:-0}" ;;
  exec*mysqladmin*) exit 0 ;;
esac`,
  );
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe("an update of the server", { timeout: 240_000 }, () => {
  const compose = () => lines("docker").map((line) => line.replace("compose -f docker-compose.prod.yml ", ""));

  it("migrates on its own before the running containers are replaced", async () => {
    const updated = await bash("scripts/vps/update.sh", [], { STDIN: "" });
    expect(updated.ok, updated.output).toBe(true);
    expect(compose()).toEqual([
      "build app",
      "up -d --wait mysql redis",
      "run --rm --no-deps migrate",
      "up -d",
      "restart proxy ops backup-offsite",
    ]);
  });

  it("replaces nothing when the migration fails", async () => {
    const updated = await bash("scripts/vps/update.sh", [], { MIGRATION_EXIT: "1" });
    expect(updated.ok).toBe(false);
    expect(updated.output).toContain("was not replaced");
    expect(compose().at(-1)).toBe("run --rm --no-deps migrate");
  });

  // 3 is what the migration program says when the running release cannot work beside a waiting migration.
  const stopped = [
    "build app",
    "up -d --wait mysql redis",
    "run --rm --no-deps migrate",
    "ps -q app worker",
    "stop app worker",
    "run --rm --no-deps migrate node dist/migrate.js --app-stopped",
  ];

  it("stops the app and the jobs before a migration they cannot work beside", async () => {
    const updated = await bash("scripts/vps/update.sh", [], { MIGRATION_EXIT: "3" });
    expect(updated.ok, updated.output).toBe(true);
    expect(updated.output).toMatch(/as before the update: \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} UTC/);
    expect(compose()).toEqual([...stopped, "up -d", "restart proxy ops backup-offsite"]);
  });

  it("leaves them stopped when that migration does not finish", async () => {
    const updated = await bash("scripts/vps/update.sh", [], { MIGRATION_EXIT: "3", STOPPED_MIGRATION_EXIT: "1" });
    expect(updated.ok).toBe(false);
    expect(updated.output).toContain("stay stopped");
    expect(compose()).toEqual(stopped);
  });

  it("pulls a pre-built registry image without building on the live host", async () => {
    const updated = await bash("scripts/vps/update.sh", ["--image", "ghcr.io/example/smartspend:abc1234"]);
    expect(updated.ok, updated.output).toBe(true);
    expect(updated.output).toContain("Pulling image ghcr.io/example/smartspend:abc1234");
    expect(compose()).toEqual([
      "pull app",
      "up -d --wait mysql redis",
      "run --rm --no-deps migrate",
      "up -d --no-build",
      "restart proxy ops backup-offsite",
    ]);
  });
});

describe("going back to another release", { timeout: 240_000 }, () => {
  const LEDGER = "0074_ledger_movement_columns";
  const back = (args: string[], extra: NodeJS.ProcessEnv = {}) => bash("scripts/vps/rollback.sh", ["--yes", ...args], extra);

  beforeEach(() => {
    // Two releases: `with` has every migration, `before` lacks the ledger's columns.
    standIn(
      "git",
      `case "$*" in
  *rev-parse*nowhere*) exit 1 ;;
  *cat-file*before:db/migrations/${LEDGER}.sql) exit 1 ;;
  checkout*) echo "$*" >>"$STAND/git" ;;
esac`,
    );
    standIn("curl", "printf 200");
  });

  const untouched = () => {
    expect(read("git")).toBe("");
    expect(lines("docker").filter((line) => /^(stop|start|compose)/.test(line))).toEqual([]);
  };

  it("is the code alone while the older release can read the database", async () => {
    for (const [ref, crossed] of [["before", ""], ["with", LEDGER]]) {
      const gone = await back(["--git-ref", ref], { CROSSED: crossed });
      expect(gone.ok, gone.output).toBe(true);
      expect(read("git")).toContain(`checkout ${ref}`);
    }
  });

  it("is refused before anything changes when it cannot", async () => {
    const refused = await back(["--git-ref", "before"], { CROSSED: LEDGER });
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain(`from before ${LEDGER}`);
    untouched();
  });

  it("is refused when the database cannot be asked, and for a release nobody knows", async () => {
    expect((await back(["--git-ref", "nowhere"])).output).toContain("no such release");
    standIn("mysql", "exit 1");
    const refused = await back(["--git-ref", "before"]);
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain("nothing was changed");
    untouched();
  });

  it("takes a backup only from before that migration, and starts nothing on it but the older release", async () => {
    const taken = async (crossed: string) => {
      const before = new Set(fs.existsSync(path.join(backups, "full")) ? fs.readdirSync(path.join(backups, "full")) : []);
      const copy = await bash("scripts/vps/backup.sh", ["full"], { CROSSED: crossed });
      expect(copy.ok, copy.output).toBe(true);
      return fs.readdirSync(path.join(backups, "full")).find((name) => !before.has(name))!;
    };
    const older = await taken("");
    const newer = await taken(LEDGER);
    fs.rmSync(at("docker"), { force: true });

    const refused = await back(["--git-ref", "before", "--db-backup", newer], { CROSSED: LEDGER });
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain(`from before ${LEDGER}`);
    untouched();

    const gone = await back(["--git-ref", "before", "--db-backup", older], { CROSSED: LEDGER });
    expect(gone.ok, gone.output).toBe(true);
    const asked = lines("docker");
    expect(asked.filter((line) => line.startsWith("start"))).toEqual(["start smartspend-ops"]);
    expect(asked.indexOf("stop --time 30 smartspend-worker")).toBeLessThan(asked.findIndex((line) => line.endsWith("up -d --no-deps app worker")));
  });

  it("reuses a cached tagged image without rebuilding", async () => {
    const gone = await back(["--git-ref", "before", "--image-tag", "abc1234"], { IMAGE_CACHED: "1" });
    expect(gone.ok, gone.output).toBe(true);
    const asked = lines("docker");
    expect(asked.some((line) => line.endsWith(" build app"))).toBe(false);
    expect(asked).toContain("compose -f docker-compose.prod.yml up -d --no-deps --no-build app worker");
  });

  it("pulls the target tag from a registry without rebuilding", async () => {
    const gone = await back(["--git-ref", "before", "--image-tag", "abc1234"], { SMARTSPEND_IMAGE: "ghcr.io/example/smartspend" });
    expect(gone.ok, gone.output).toBe(true);
    const asked = lines("docker");
    expect(asked.some((line) => line.endsWith(" build app"))).toBe(false);
    expect(asked).toContain("compose -f docker-compose.prod.yml pull app");
    expect(asked).toContain("compose -f docker-compose.prod.yml up -d --no-deps --no-build app worker");
  });
});

describe("migration preflight checks", { timeout: 240_000 }, () => {
  const writeFreshOffsite = () => {
    const now = Math.floor(Date.now() / 1000);
    const status = path.join(backups, "status", "offsite");
    fs.mkdirSync(path.dirname(status), { recursive: true });
    fs.writeFileSync(status, `full_epoch=${now}\nbinlog_epoch=${now}\n`);
  };

  it("passes with pending migrations allowed and prints what is pending", async () => {
    writeFreshOffsite();
    const res = await bash("scripts/vps/preflight.sh", [], {
      DOCTOR_EXIT: "0",
      DOCTOR_OUT: "Schema: matches db/schema.ts.\nMigrations: 1 pending:\n  - 0085_sample",
    });
    expect(res.ok, res.output).toBe(true);
    expect(res.output).toContain("0085_sample");
    expect(read("docker")).toContain("node dist/db-doctor.js --strict --allow-pending");
  });

  it("prints the doctor report on schema drift and reports database errors distinctly", async () => {
    writeFreshOffsite();
    const drift = await bash("scripts/vps/preflight.sh", [], {
      DOCTOR_EXIT: "1",
      DOCTOR_OUT: "column expenses.amount is int, the schema says decimal(10,2)",
    });
    expect(drift.ok).toBe(false);
    expect(drift.output).toContain("column expenses.amount");
    expect(drift.output).toContain("PREFLIGHT_FAIL_JOURNAL_DESYNC");

    const unreachable = await bash("scripts/vps/preflight.sh", [], {
      DOCTOR_EXIT: "1",
      DOCTOR_OUT: "connect ECONNREFUSED 127.0.0.1:3306",
    });
    expect(unreachable.ok).toBe(false);
    expect(unreachable.output).toContain("ECONNREFUSED");
    expect(unreachable.output).toContain("PREFLIGHT_FAIL_DATABASE_UNREACHABLE");
  });
});

describe("a full backup", { timeout: 240_000 }, () => {
  const manifest = () => {
    const [stamp] = fs.readdirSync(path.join(backups, "full"));
    return fs.readFileSync(path.join(backups, "full", stamp, "manifest"), "utf8");
  };

  it("counts as of when its dump ended, so no restore to an earlier moment picks it", async () => {
    const taken = await bash("scripts/vps/backup.sh", ["full"]);
    expect(taken.ok, taken.output).toBe(true);
    expect(Number(/created_epoch=(\d+)/.exec(manifest())![1])).toBeGreaterThanOrEqual(Number(read("dumped-at")));
  });

  it("is not started when the disk has no room for it", async () => {
    // A limit of 0% is a disk with no room left at all.
    const taken = await bash("scripts/vps/backup.sh", ["full"], { DISK_FULL_PERCENT: "0" });
    expect(taken.ok).toBe(false);
    expect(taken.output).toContain("no room for a full backup");
    expect(read("dumped-at")).toBe("");
  });

  // Four looks of the real schedule, a minute apart to it, with a backup that always fails.
  async function fourLooks(extra: NodeJS.ProcessEnv) {
    fs.mkdirSync(at("ops"), { recursive: true });
    for (const name of ["ops-loop.sh", "lib.sh"]) fs.copyFileSync(path.join("scripts/vps", name), at("ops", name));
    fs.writeFileSync(at("ops", "backup.sh"), `[ "$1" != full ] || { echo try >>"$STAND/tries"; exit 1; }\n`);
    fs.writeFileSync(at("ops", "watch.sh"), "exit 0\n");
    standIn("sleep", `command -p sleep 1\necho look >>"$STAND/looks"\n[ "$(wc -l <"$STAND/looks")" -lt 4 ] || kill "$PPID"`);
    await bash(slashes(at("ops", "ops-loop.sh")), [], {
      ALERT_WEBHOOK_URL: "http://webhook.invalid",
      HEARTBEAT_URL: "http://beat.invalid",
      SMARTSPEND_DOMAIN: "api.example.com",
      ...extra,
    });
    return { tries: lines("tries").length, alerts: lines("sent").length };
  }

  it("that failed waits before the next try, and rings once", async () => {
    expect(await fourLooks({})).toEqual({ tries: 1, alerts: 1 });
  });

  it("is tried again after the pause, and still rings only once an hour", async () => {
    const { tries, alerts } = await fourLooks({ BACKUP_RETRY_SECONDS: "0" });
    expect(tries).toBeGreaterThan(1);
    expect(alerts).toBe(1);
  });
});

describe("a restore that refuses the copy", { timeout: 240_000 }, () => {
  const restore = (args: string[], extra: NodeJS.ProcessEnv) =>
    bash("scripts/vps/restore.sh", ["--yes", ...args], { APP_CONTAINERS: "smartspend-app", ...extra });

  it("says the app is still stopped and how to start it", async () => {
    await bash("scripts/vps/backup.sh", ["full"]);
    const refused = await restore([], { RESTORED_ROWS: "10" });
    expect(refused.ok).toBe(false);
    expect(refused.output).toContain("came back with 10 rows");
    expect(refused.output).toContain("start them with: docker start smartspend-app");
    expect(lines("docker").filter((line) => line.startsWith("start"))).toEqual([]);
  });

  it("takes it when told the missing rows were checked", async () => {
    await bash("scripts/vps/backup.sh", ["full"]);
    const restored = await restore(["--accept-fewer-rows"], { RESTORED_ROWS: "10" });
    expect(restored.ok, restored.output).toBe(true);
    expect(restored.output).toContain("taken as it is");
    expect(restored.output).not.toContain("stopped part way");
    expect(lines("docker")).toContain("start smartspend-app");
  });
});

describe("the copy off the server", { timeout: 240_000 }, () => {
  it("compares each file once, when it arrives", async () => {
    standIn(
      "rclone",
      `[ "$1" != check ] || { while [ "$1" != --files-from ]; do shift; done; cat "$2" >>"$STAND/compared"; echo -- >>"$STAND/compared"; }`,
    );
    const copy = (name: string) => {
      const file = path.join(backups, "full", name, "manifest");
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, "created_epoch=1\n");
    };
    const pass = () => bash("scripts/vps/offsite.sh", ["once"], { BACKUP_REMOTE: "offsite:bucket" });
    copy("first");
    await pass();
    await pass();
    copy("second");
    await pass();
    expect(lines("compared")).toEqual(["full/first/manifest", "--", "full/second/manifest", "--"]);
  });
});
