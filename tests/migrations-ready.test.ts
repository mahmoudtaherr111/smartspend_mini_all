// Direct checks for migrationsReady() and its _journal.json lookup paths.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queryMock = vi.hoisted(() => vi.fn());

vi.mock("mysql2/promise", () => ({
  default: {
    createPool: () => ({
      on: vi.fn(),
      query: queryMock,
      execute: queryMock,
      getConnection: async () => ({
        query: queryMock,
        execute: queryMock,
        release: vi.fn(),
        destroy: vi.fn(),
      }),
      pool: { _allConnections: [], _freeConnections: [], _connectionQueue: [] },
    }),
  },
}));

import { migrationsReady, resetMigrationsReadyCache } from "../api/queries/connection";

const journal = JSON.parse(
  fs.readFileSync(path.resolve("db/migrations/meta/_journal.json"), "utf8"),
) as { entries: Array<{ when: number }> };
const allWhens = journal.entries.map((entry) => Number(entry.when));

describe("migrationsReady()", () => {
  const originalCwd = process.cwd();

  beforeEach(() => {
    queryMock.mockReset();
    resetMigrationsReadyCache();
  });

  afterEach(() => {
    process.chdir(originalCwd);
    resetMigrationsReadyCache();
  });

  it("checks ../db/migrations/meta/_journal.json between cwd and ../../db/migrations/meta/_journal.json", () => {
    const source = fs.readFileSync(path.resolve("api/queries/connection.ts"), "utf8");
    const cwdIdx = source.indexOf('path.resolve(process.cwd(), "db/migrations/meta/_journal.json")');
    const distIdx = source.indexOf('fileURLToPath(new URL("../db/migrations/meta/_journal.json", import.meta.url))');
    const srcIdx = source.indexOf('fileURLToPath(new URL("../../db/migrations/meta/_journal.json", import.meta.url))');
    expect(cwdIdx).toBeGreaterThan(-1);
    expect(distIdx).toBeGreaterThan(cwdIdx);
    expect(srcIdx).toBeGreaterThan(distIdx);
  });

  it("returns true when every journal entry is recorded (ignoring app-stopped markers) and caches the result", async () => {
    queryMock.mockResolvedValueOnce([
      [
        ...allWhens.map((when) => ({ hash: `h-${when}`, created_at: String(when) })),
        { hash: "app-stopped:0074_ledger_movement_columns", created_at: null },
      ],
    ]);

    expect(await migrationsReady()).toBe(true);
    expect(await migrationsReady()).toBe(true);
    expect(queryMock).toHaveBeenCalledTimes(1);
  });

  it("returns false when a migration is missing or the query fails, even when cwd lacks db/migrations", async () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), "migrations-ready-"));
    try {
      process.chdir(emptyDir);
      queryMock.mockResolvedValueOnce([
        allWhens.slice(0, -1).map((when) => ({ hash: `h-${when}`, created_at: when })),
      ]);
      expect(await migrationsReady()).toBe(false);

      resetMigrationsReadyCache();
      queryMock.mockRejectedValueOnce(new Error("connection lost"));
      expect(await migrationsReady()).toBe(false);
    } finally {
      process.chdir(originalCwd);
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
