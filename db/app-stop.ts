/**
 * A migration the release before it cannot work beside says so on a line of its own: `-- needs: app stopped`.
 * `scripts/db-migrate.ts` then refuses to apply it to a database in use until it is told the app is stopped, and
 * before its first change leaves a row in the migration journal that names it, without a time. That row is how
 * `scripts/vps/rollback.sh` knows which releases can still read the database, also after a migration that stopped part way.
 */
export const needsAppStopped = (migrationSql: string): boolean => /^-- needs: app stopped\s*$/m.test(migrationSql);

/** The journal row of such a migration. `app_stops` in `scripts/vps/lib.sh` reads it. */
export const appStopRow = (tag: string): string => `app-stopped:${tag}`;

/** True when every migration timestamp in `_journal.json` has been recorded (ignoring `app-stopped:` markers). */
export function areMigrationsCurrent(
  expectedWhens: readonly number[],
  recordedRows: ReadonlyArray<{ hash?: string | null; created_at: number | string | null }>,
): boolean {
  if (expectedWhens.length === 0) return true;
  const recordedWhens = new Set<number>();
  for (const row of recordedRows) {
    if (typeof row.hash === "string" && row.hash.startsWith("app-stopped:")) continue;
    if (row.created_at === null || row.created_at === undefined || row.created_at === "") continue;
    const when = Number(row.created_at);
    if (Number.isFinite(when)) recordedWhens.add(when);
  }
  return expectedWhens.every((when) => recordedWhens.has(when));
}
