/**
 * Centralized System Settings Cache
 *
 * Eliminates 24+ redundant `SELECT * FROM system_settings` queries per request cycle.
 * Settings are held in-process for up to 5 minutes. An admin write calls
 * `invalidateSettingsCache()`, which clears this process and bumps a generation counter in
 * Redis (`settingsgen`); every other process compares that counter at most every 10
 * seconds and reloads when it moved (`watchGeneration` in `./shared-generation`). Before the
 * counter, a setting changed on one server process (a plan limit, a threshold, a model) took
 * up to five minutes to reach the others, and the classification cache, keyed by the
 * settings, answered by the old ones meanwhile. Without Redis the counter is per process and
 * the 5-minute TTL is the bound.
 */

import { db } from "../queries/connection";
import { systemSettings } from "../../db/schema";
import { inArray } from "drizzle-orm";
import { watchGeneration } from "./shared-generation";
import { settingDefaults } from "./system-settings-registry";

let cachedSettings: Record<string, string> | null = null;
let cacheExpiresAt = 0;
const CACHE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const generation = watchGeneration("settingsgen");

/**
 * Returns system settings from in-memory cache, or fetches from MySQL if cache is stale.
 * This replaces all direct `db.select().from(systemSettings)` calls across the codebase.
 */
export async function getSystemSettings(reader?: Pick<typeof db, "select">, options: { keys?: string[]; lock?: boolean } = {}): Promise<Record<string, string>> {
  if (reader) {
    // A write transaction must not wait for another pool connection or publish uncommitted settings into a cache.
    const query = reader.select().from(systemSettings).where(options.keys?.length ? inArray(systemSettings.key, options.keys) : undefined);
    const rows = options.lock ? await query.for("share") : await query;
    return Object.fromEntries(rows.filter((row) => row.key && row.value !== null).map((row) => [row.key, row.value!]));
  }
  const now = Date.now();
  if (cachedSettings && cacheExpiresAt > now && !(await generation.moved(now))) return cachedSettings;

  const loadedUnder = await generation.current();
  const rows = await db.select().from(systemSettings);
  // The registry's defaults for every key never saved, so the server applies exactly what the console shows
  // (`admin.getSettings` shows the same defaults). Empty defaults stay absent: readers treat "" as unset.
  const settings: Record<string, string> = {};
  for (const [key, value] of Object.entries(settingDefaults())) {
    if (value) settings[key] = value;
  }
  for (const row of rows) {
    if (row.key && row.value) {
      settings[row.key] = row.value;
    }
  }

  cachedSettings = settings;
  cacheExpiresAt = now + CACHE_TTL_MS;
  generation.loaded(loadedUnder, now);
  return settings;
}

/**
 * Invalidates the settings cache here and in every other process. Call this after admin
 * updates to system_settings.
 */
export function invalidateSettingsCache(): void {
  cachedSettings = null;
  cacheExpiresAt = 0;
  void generation.bump();
}
