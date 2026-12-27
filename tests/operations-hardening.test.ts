// Focused checks for database credential parsing, storage status severity, and container/CI settings.
import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { databaseName, mysqlConnectionConfig } from "../db/sign-in";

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
  it("passes passwords with reserved URL characters verbatim when fields are separated", () => {
    for (const password of ["pa#ss", "pa/ss", "p@ss?w", "pa%ss", "p:a s:s"]) {
      const cfg = mysqlConnectionConfig("mysql://smartspend@mysql:3306/smartspend", {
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
    expect(databaseName("mysql://smartspend@mysql:3306/smartspend", { database: "money" })).toBe("money");
  });

  it("keeps URI mode with allowPublicKeyRetrieval when no separate fields are provided", () => {
    const cfg = mysqlConnectionConfig("mysql://smartspend:plain@127.0.0.1:3306/smartspend");
    expect(cfg).toEqual({ uri: "mysql://smartspend:plain@127.0.0.1:3306/smartspend?allowPublicKeyRetrieval=true" });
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

  it("pins CI integration services to the same major/minor versions as production", () => {
    const ci = fs.readFileSync(".github/workflows/ci.yml", "utf8");
    expect(ci).toContain("image: mysql:8.4");
    expect(ci).toContain("image: redis:7.4-alpine");
    expect(ci).not.toContain("image: mysql:8.0");
  });
});
