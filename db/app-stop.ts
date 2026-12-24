/**
 * A migration the release before it cannot work beside says so on a line of its own: `-- needs: app stopped`.
 * `scripts/db-migrate.ts` then refuses to apply it to a database in use until it is told the app is stopped, and
 * before its first change leaves a row in the migration journal that names it, without a time. That row is how
 * `scripts/vps/rollback.sh` knows which releases can still read the database, also after a migration that stopped part way.
 */
export const needsAppStopped = (migrationSql: string): boolean => /^-- needs: app stopped\s*$/m.test(migrationSql);

/** The journal row of such a migration. `app_stops` in `scripts/vps/lib.sh` reads it. */
export const appStopRow = (tag: string): string => `app-stopped:${tag}`;
