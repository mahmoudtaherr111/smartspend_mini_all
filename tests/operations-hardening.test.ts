// Focused checks for database credential parsing, db-doctor journal logic, storage status severity, and container/CI settings.
import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { areMigrationsCurrent } from "../db/app-stop";
import { databaseName, mysqlConnectionConfig } from "../db/sign-in";
import { evaluateJournal, shouldFailDoctor, type MigrationFile } from "../scripts/db-doctor";

const storageState = vi.hoisted(() => ({ objectStorage: false }));

vi.mock("../api/queries/connection", () => ({
  db: { select: () => ({ from: () => ({ where: async () => [] }) }) },
  mysqlPool: { query: async () => [[{ last: 0 }]] },
}));
vi.mock("../api/lib/redis-client", () => ({
  getCacheRuntimeStatus: () => ({ redisConfigured: true, redisConnected: true, hitRatePercent: 99 }),
  stateClaim: async () => true,
  stateDel: async () => undefined,
  stateGet: async () => null,
  stateSet: async () => undefined,
}));
vi.mock("../api/lib/settings-cache", () => ({ getSystemSettings: async () => ({}) }));
vi.mock("../api/lib/send-health", () => ({
  recordSends: async () => undefined,
  sendHealth: async () => ({ refused: 0, taken: 0, code: null, urgent: false, failing: false }),
}));
vi.mock("../api/lib/whatsapp/client", () => ({ whatsAppConfig: () => null, businessNumber: async () => ({}), listTemplates: async () => [] }));
vi.mock("../api/services/firebase", () => ({ isFirebaseInitialized: false }));
vi.mock("../api/services/storage", async () => {
  const { S3StorageDriver } = await import("../api/services/storage/s3-driver");
  const { LocalStorageDriver } = await import("../api/services/storage/local-driver");
  return {
    getStorageDriver: () => (storageState.objectStorage ? new S3StorageDriver() : new LocalStorageDriver()),
  };
});

import { env } from "../api/lib/env";
import { loadServerStatus } from "../api/services/server-status";

describe("database connection configuration", () => {
  it("skips URL parsing when all five separate fields are provided, even with an unencoded raw DATABASE_URL", () => {
    for (const password of ["pa$ss", "pa#ss", "pa/ss", "p@ss?w", "pa%ss", "p$a#s/s@w?o%rd", "p:a s:s"]) {
      // Raw unencoded URL that would throw or misparse in `new URL(...)` if parsed unnecessarily.
      const rawUrl = `mysql://smartspend:${password}@mysql:3306/smartspend`;
      const cfg = mysqlConnectionConfig(rawUrl, {
        host: "mysql",
        port: "3306",
        user: "smartspend",
        password,
        database: "smartspend",
      });
      expect(cfg).toEqual({
        host: "mysql",
        port: 3306,
        user: "smartspend",
        password,
        database: "smartspend",
        allowPublicKeyRetrieval: true,
      });
    }
    expect(databaseName("mysql://smartspend:p#a/s$s@mysql:3306/smartspend", { database: "money" })).toBe("money");
  });

  it("falls back to parsing DATABASE_URL only for omitted fields when partial overrides are supplied", () => {
    const cfg = mysqlConnectionConfig("mysql://smartspend@mysql:3307/smartspend", {
      host: "db-internal",
      password: "pa#ss$1/2@3?4%5",
    });
    expect(cfg).toEqual({
      host: "db-internal",
      port: 3307,
      user: "smartspend",
      password: "pa#ss$1/2@3?4%5",
      database: "smartspend",
      allowPublicKeyRetrieval: true,
    });
  });

  it("keeps URI mode with allowPublicKeyRetrieval when no separate fields are provided", () => {
    const cfg = mysqlConnectionConfig("mysql://smartspend:plain@127.0.0.1:3306/smartspend");
    expect(cfg).toEqual({ uri: "mysql://smartspend:plain@127.0.0.1:3306/smartspend?allowPublicKeyRetrieval=true" });
  });
});

describe("db-doctor journal and strict evaluation", () => {
  const files: MigrationFile[] = [
    { idx: 0, when: 1000, tag: "0001_init", hash: "h1", stops: false },
    { idx: 1, when: 2000, tag: "0002_ledger", hash: "h2", stops: true },
    { idx: 2, when: 3000, tag: "0003_new_col", hash: "h3", stops: false },
  ];

  it("allows schema-changing pending migrations in --check-journal and --strict --allow-pending, while failing plain --strict", () => {
    const recorded = [
      { hash: "h1", createdAt: 1000 },
      { hash: "app-stopped:0002_ledger", createdAt: null },
      { hash: "h2", createdAt: 2000 },
    ];
    const journal = evaluateJournal(files, recorded, 10);
    expect(journal.hasJournal).toBe(true);
    expect(journal.journalErrors).toEqual([]);
    expect(journal.pending.map((m) => m.tag)).toEqual(["0003_new_col"]);

    const futureSchemaProblems = ["column expenses.new_col is missing (int)"];
    expect(
      shouldFailDoctor({ problems: futureSchemaProblems, journal, strict: false, allowPending: false, checkJournal: true }),
    ).toBe(false);
    expect(
      shouldFailDoctor({ problems: futureSchemaProblems, journal, strict: true, allowPending: true, checkJournal: false }),
    ).toBe(false);
    expect(
      shouldFailDoctor({ problems: futureSchemaProblems, journal, strict: true, allowPending: false, checkJournal: false }),
    ).toBe(true);
  });

  it("fails on real schema drift when zero migrations are pending", () => {
    const recorded = files.map((f) => ({ hash: f.hash, createdAt: f.when }));
    const journal = evaluateJournal(files, recorded, 10);
    expect(journal.pending).toEqual([]);
    const drift = ["column expenses.amount is int, the schema says decimal(10,2)"];
    expect(shouldFailDoctor({ problems: drift, journal, strict: true, allowPending: false, checkJournal: false })).toBe(true);
    expect(shouldFailDoctor({ problems: drift, journal, strict: true, allowPending: true, checkJournal: false })).toBe(true);
  });

  it("fails on missing journal for non-empty databases, but allows fresh empty databases in --check-journal", () => {
    const nonEmpty = evaluateJournal(files, null, 4);
    expect(nonEmpty.missingJournalOnExistingDb).toBe(true);
    expect(nonEmpty.journalErrors.length).toBeGreaterThan(0);
    expect(shouldFailDoctor({ problems: [], journal: nonEmpty, strict: false, allowPending: false, checkJournal: true })).toBe(true);
    expect(shouldFailDoctor({ problems: [], journal: nonEmpty, strict: true, allowPending: true, checkJournal: false })).toBe(true);

    const empty = evaluateJournal(files, null, 0);
    expect(empty.missingJournalOnExistingDb).toBe(false);
    expect(empty.journalErrors).toEqual([]);
    expect(empty.pending).toHaveLength(3);
    expect(shouldFailDoctor({ problems: [], journal: empty, strict: false, allowPending: false, checkJournal: true })).toBe(false);
  });

  it("fails --check-journal when recorded rows contain unknown timestamps or skip an earlier migration", () => {
    const unknown = evaluateJournal(files, [{ hash: "h1", createdAt: 1000 }, { hash: "hx", createdAt: 9999 }], 10);
    expect(unknown.journalErrors[0]).toContain("9999");
    expect(shouldFailDoctor({ problems: [], journal: unknown, strict: false, allowPending: false, checkJournal: true })).toBe(true);

    const gapped = evaluateJournal(files, [{ hash: "h1", createdAt: 1000 }, { hash: "h3", createdAt: 3000 }], 10);
    expect(gapped.journalErrors[0]).toContain("0002_ledger");
    expect(shouldFailDoctor({ problems: [], journal: gapped, strict: false, allowPending: false, checkJournal: true })).toBe(true);
  });

  it("checks readiness migration state while ignoring app-stopped markers and accepting numeric strings", () => {
    expect(
      areMigrationsCurrent(
        [1000, 2000],
        [
          { hash: "h1", created_at: "1000" },
          { hash: "app-stopped:0002_ledger", created_at: null },
          { hash: "h2", created_at: 2000 },
        ],
      ),
    ).toBe(true);
    expect(
      areMigrationsCurrent(
        [1000, 2000, 3000],
        [
          { hash: "h1", created_at: 1000 },
          { hash: "app-stopped:0002_ledger", created_at: null },
          { hash: "h2", created_at: 2000 },
        ],
      ),
    ).toBe(false);
    expect(areMigrationsCurrent([1000], [])).toBe(false);
    expect(areMigrationsCurrent([1000], [{ hash: "app-stopped:0001_init", created_at: 1000 }])).toBe(false);
    expect(areMigrationsCurrent([], [])).toBe(true);
  });
});

describe("storage status check in production", () => {
  it("warns instead of failing when object storage is not configured", async () => {
    const prevEnv = env.NODE_ENV;
    (env as { NODE_ENV: string }).NODE_ENV = "production";
    storageState.objectStorage = false;
    try {
      const status = await loadServerStatus();
      expect(status.checks.find((c) => c.id === "storage")?.state).toBe("warn");
      storageState.objectStorage = true;
      const withS3 = await loadServerStatus();
      expect(withS3.checks.find((c) => c.id === "storage")?.state).toBe("ok");
    } finally {
      (env as { NODE_ENV: string }).NODE_ENV = prevEnv;
      storageState.objectStorage = false;
    }
  });
});

describe("container and CI configuration", () => {
  it("runs the production container as non-root with a writable storage directory", () => {
    const dockerfile = fs.readFileSync("Dockerfile", "utf8");
    expect(dockerfile).toContain("RUN mkdir -p /app/storage/uploads && chown -R node:node /app/storage");
    expect(dockerfile).toMatch(/^USER node\s*$/m);
  });

  it("sets memory limits, OOM priorities, separate DB password, and tagged image in production Compose", () => {
    const compose = fs.readFileSync("docker-compose.prod.yml", "utf8");
    expect(compose).toContain("x-app-image: &app-image ${SMARTSPEND_IMAGE:-smartspend-api}:${SMARTSPEND_IMAGE_TAG:-latest}");
    expect(compose).toContain("DATABASE_URL: mysql://${MYSQL_USER:-smartspend}@mysql:3306/${MYSQL_DATABASE:-smartspend}");
    expect(compose).toContain("DB_PASSWORD: ${MYSQL_PASSWORD}");
    expect(compose).not.toContain(":${MYSQL_PASSWORD}@mysql:");

    const services = new Map(compose.split(/\r?\n(?= {2}[a-z][\w-]*:\r?\n)/).map((block) => [block.trim().split(":")[0], block]));
    for (const name of ["mysql", "redis", "migrate", "app", "worker", "certs-init", "proxy", "certbot", "ops", "backup-offsite"]) {
      expect(services.get(name), `mem_limit on ${name}`).toMatch(/^\s+mem_limit:/m);
    }
    expect(services.get("mysql")).toMatch(/oom_score_adj:\s*-500/);
    expect(services.get("app")).toMatch(/oom_score_adj:\s*500/);
    expect(services.get("worker")).toMatch(/oom_score_adj:\s*500/);
  });

  it("pins CI services, waits for MySQL TCP readiness, and alerts on main failures", () => {
    const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");
    expect(ci).toContain("image: mysql:8.4");
    expect(ci).toContain("image: redis:7.4-alpine");
    expect(ci).not.toContain("image: mysql:8.0");
    expect(ci).toContain('mysqladmin ping -h 127.0.0.1 --silent');
    expect(ci).toContain("--health-start-period 10s");
    expect(ci).toContain("notify-failure:");
    expect(ci).toContain("secrets.ALERT_WEBHOOK_URL");
    expect(ci).toContain("failure()");
  });

  it("gates Docker image publishing on green CI on main and uses 7-char SHAs", () => {
    const workflow = fs.readFileSync(".github/workflows/docker-image.yml", "utf8");
    expect(workflow).toContain("workflow_run:");
    expect(workflow).toContain('workflows: ["CI — SmartSpend AI"]');
    expect(workflow).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(workflow).toContain("github.event.workflow_run.head_sha");
    expect(workflow).toContain("git rev-parse --short=7 HEAD");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).not.toMatch(/^\s+push:\s*\r?\n\s+branches:\s*\[main\]/m);
  });

  it("documents single-quoted MySQL passwords in .env.example", () => {
    const envExample = fs.readFileSync(".env.example", "utf8");
    expect(envExample).toContain("MYSQL_PASSWORD='change-me'");
    expect(envExample).toContain("MYSQL_ROOT_PASSWORD='change-me-too'");
  });
});
