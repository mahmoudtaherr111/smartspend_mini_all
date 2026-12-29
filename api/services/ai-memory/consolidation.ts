/**
 * The nightly pass over users' memory (`memory-consolidation` in api/boot.ts, once a day in the Cairo hour the admin
 * sets). Writers already hold the caps when they write (caps.ts), so this is what time does to memory, and what the
 * writers cannot see:
 *
 *   1. rows whose end date has passed are expired (a declined offer after its thirty days, a follow-up past its date);
 *   2. two active rows of one slot: the newer statement wins and the other is replaced;
 *   3. the same thing said twice in one section (same words, or nearly, with the same numbers) is kept once;
 *   4. a payday or income memory moves to the profile, or, when the profile disagrees and cannot say which is newer,
 *      is flagged as a conflict and left alone (profile-route.ts);
 *   5. the caps are enforced and old episodes folded into monthly digests (caps.ts);
 *   6. a digest that was only joined is rewritten by a text model, within a budget (digest-model.ts);
 *   7. rows that were replaced, closed, expired long ago are deleted for good.
 *
 * Deterministic rules come first and need no model; the model is used only to rewrite a joined digest. A run is
 * bounded (users and model calls per run), safe to run twice (every step reads what is there and converges), and logs
 * counts only, never what a memory says.
 */
import { and, eq, inArray, lt, sql } from "drizzle-orm";
import { aiMemoryItems } from "../../../db/schema";
import { businessTimeLabel } from "../../lib/app-time";
import { createLogger } from "../../lib/log";
import { getSystemSettings } from "../../lib/settings-cache";
import { db } from "../../queries/connection";
import { hasAiConsent } from "../../lib/ai-consent";
import { askDigestModel, type DigestAsk } from "./digest-model";
import { deleteMemoryRows, enforceMemoryCaps, type CapsResult } from "./caps";
import { schedulerIsStopping } from "../scheduler-lock";
import { bareText, digestContent, digestMonth } from "./episodes";
import { invalidateMemoryUserCache } from "./memory-retriever";
import {
  compareWithProfile,
  numbersIn,
  PROFILE_ROUTES,
  routedValue,
  writeToProfile,
} from "./profile-route";
import { capOf, memoryLimitsFrom, MEMORY_SECTIONS, sectionOf, type MemoryLimits } from "./sections";
import { observedMemoryTime, withMemoryOwnerLock, type MemoryOwner } from "./slot-store";
import { readSlot, slotMeta } from "./slots";
import { contentHash, keywordTokens, normalizeMemoryText } from "./text-utils";
import { getSmartProfile, type SmartUserProfile } from "../user-profile-service";

const log = createLogger("memory-consolidation");

export interface CleanupRow {
  id: number;
  memoryType: string;
  section: string;
  importance: number;
  content: string;
  validUntil: Date | null;
  metadata: unknown;
}

export interface CleanupPlan {
  /** Past their end date. */
  expire: number[];
  /** Of the expired, the follow-ups: finished threads. */
  closedFollowups: number;
  /** Older statements of a slot that a newer one replaces. */
  contradicted: number[];
  /** Repeats of something kept once. */
  duplicated: number[];
  /** Rows filed in the wrong section: where each belongs. */
  reclassify: Array<{ id: number; section: string }>;
}

const DAY_MS = 86_400_000;

function metaOf(row: { metadata: unknown }): Record<string, unknown> {
  return row.metadata && typeof row.metadata === "object" ? (row.metadata as Record<string, unknown>) : {};
}

/** Two sentences say the same when their words are (nearly) the same and so are their numbers. */
export function sameStatement(a: string, b: string): boolean {
  const left = normalizeMemoryText(a);
  const right = normalizeMemoryText(b);
  if (!left || !right) return false;
  const numbersA = numbersIn(a).sort().join(",");
  const numbersB = numbersIn(b).sort().join(",");
  if (numbersA !== numbersB) return false;
  if (left === right) return true;
  const tokensA = keywordTokens(a);
  const tokensB = keywordTokens(b);
  if (tokensA.size < 3 || tokensB.size < 3) return false;
  const shared = [...tokensA].filter((token) => tokensB.has(token)).length;
  return shared / (tokensA.size + tokensB.size - shared) >= 0.85;
}

/**
 * What the deterministic steps do to a user's active rows, as a plan: no database. A row is in at most one list, in the
 * order expired, contradicted, duplicated, so no row is changed twice.
 */
export function planCleanup(rows: CleanupRow[], now: Date): CleanupPlan {
  const plan: CleanupPlan = { expire: [], closedFollowups: 0, contradicted: [], duplicated: [], reclassify: [] };
  const live: CleanupRow[] = [];
  for (const row of rows) {
    const end = row.validUntil ?? slotMeta(row.metadata).validUntil;
    if (end && end.getTime() < now.getTime()) {
      plan.expire.push(row.id);
      if (row.memoryType === "followup") plan.closedFollowups += 1;
      continue;
    }
    live.push(row);
  }

  const newest = (a: CleanupRow, b: CleanupRow) => {
    const byTime = observedMemoryTime(b.metadata) - observedMemoryTime(a.metadata);
    if (byTime) return byTime;
    return Number(metaOf(b).explicit === true) - Number(metaOf(a).explicit === true) || b.id - a.id;
  };

  const bySlot = new Map<string, CleanupRow[]>();
  for (const row of live) {
    const slot = slotMeta(row.metadata).slot;
    if (slot) bySlot.set(slot, [...(bySlot.get(slot) ?? []), row]);
  }
  const gone = new Set<number>();
  for (const group of bySlot.values()) {
    if (group.length < 2) continue;
    const [, ...older] = [...group].sort(newest);
    for (const row of older) {
      plan.contradicted.push(row.id);
      gone.add(row.id);
    }
  }

  // Repeats within a section, episodes aside (each call's line differs by its day and is folded, not merged).
  const kept = live.filter((row) => !gone.has(row.id) && row.section !== "episode");
  for (const section of MEMORY_SECTIONS) {
    const inSection = kept.filter((row) => row.section === section).sort((a, b) => b.importance - a.importance || b.id - a.id);
    const winners: CleanupRow[] = [];
    for (const row of inSection) {
      if (winners.some((winner) => sameStatement(winner.content, row.content))) {
        plan.duplicated.push(row.id);
        gone.add(row.id);
      } else {
        winners.push(row);
      }
    }
  }

  for (const row of live) {
    if (gone.has(row.id)) continue;
    const meta = metaOf(row);
    const right = sectionOf(row.memoryType, readSlot(meta.slot)?.slot ?? null, meta.explicit === true);
    if (right !== row.section) plan.reclassify.push({ id: row.id, section: right });
  }
  return plan;
}

export interface UserCounts {
  expired: number;
  closedFollowups: number;
  contradicted: number;
  duplicated: number;
  reclassified: number;
  routed: number;
  retired: number;
  conflicts: number;
  caps: CapsResult;
}

const NO_CAPS: CapsResult = { evicted: 0, folded: 0, digestsWritten: 0, digestsDropped: 0 };

/**
 * Steps 1 to 5 for one user, in one transaction under the account-row lock the writers use, so a call finishing at the
 * same moment is either before it or after it.
 */
export async function consolidateUser(owner: MemoryOwner, limits: MemoryLimits, now = new Date()): Promise<UserCounts> {
  const counts: UserCounts = {
    expired: 0,
    closedFollowups: 0,
    contradicted: 0,
    duplicated: 0,
    reclassified: 0,
    routed: 0,
    retired: 0,
    conflicts: 0,
    caps: { ...NO_CAPS },
  };
  await withMemoryOwnerLock(owner, async (tx) => {
    const scope = and(eq(aiMemoryItems.userId, owner.userId), eq(aiMemoryItems.userType, owner.userType));
    const rows = await tx
      .select({
        id: aiMemoryItems.id,
        memoryType: aiMemoryItems.memoryType,
        section: aiMemoryItems.section,
        importance: aiMemoryItems.importance,
        content: aiMemoryItems.content,
        validUntil: aiMemoryItems.validUntil,
        metadata: aiMemoryItems.metadata,
      })
      .from(aiMemoryItems)
      .where(and(scope, eq(aiMemoryItems.status, "active")))
      .orderBy(aiMemoryItems.id)
      .limit(5000);
    const plan = planCleanup(rows, now);
    const setStatus = async (ids: number[], status: string) => {
      if (ids.length) await tx.update(aiMemoryItems).set({ status }).where(and(scope, inArray(aiMemoryItems.id, ids)));
    };
    await setStatus(plan.expire, "expired");
    await setStatus([...plan.contradicted, ...plan.duplicated], "replaced");
    for (const change of plan.reclassify) {
      await tx.update(aiMemoryItems).set({ section: change.section }).where(and(scope, eq(aiMemoryItems.id, change.id)));
    }
    counts.expired = plan.expire.length;
    counts.closedFollowups = plan.closedFollowups;
    counts.contradicted = plan.contradicted.length;
    counts.duplicated = plan.duplicated.length;
    counts.reclassified = plan.reclassify.length;

    // Payday and income belong to the profile (profile-route.ts).
    const gone = new Set([...plan.expire, ...plan.contradicted, ...plan.duplicated]);
    const routed = rows.filter((row) => {
      const slot = slotMeta(row.metadata).slot;
      return !gone.has(row.id) && slot !== null && PROFILE_ROUTES[slot] !== undefined && metaOf(row).profileConflict !== true;
    });
    let profile: SmartUserProfile | null = null;
    for (const row of routed) {
      const slot = slotMeta(row.metadata).slot;
      const parsed = routedValue(slot, row.content);
      if (!parsed) continue;
      profile ??= await getSmartProfile(owner.userId, owner.userType);
      const observed = new Date(observedMemoryTime(row.metadata) || now.getTime());
      const comparison = compareWithProfile(profile, parsed.route, parsed.value, observed);
      if (comparison === "unknown") {
        await tx
          .update(aiMemoryItems)
          .set({ metadata: sql`JSON_SET(COALESCE(${aiMemoryItems.metadata}, JSON_OBJECT()), '$.profileConflict', TRUE)` })
          .where(and(scope, eq(aiMemoryItems.id, row.id)));
        counts.conflicts += 1;
        continue;
      }
      if (comparison === "empty" || comparison === "memory_newer") {
        await writeToProfile(owner, parsed.route, parsed.value, observed, profile);
        profile = await getSmartProfile(owner.userId, owner.userType);
        counts.routed += 1;
      } else {
        counts.retired += 1;
      }
      await setStatus([row.id], "replaced");
    }

    counts.caps = await enforceMemoryCaps(tx, owner, { limits, now });
  });
  return counts;
}

export interface RefineDeps {
  ask: DigestAsk;
  /** How many model calls may still be made in this run. */
  budget: { calls: number };
}

/**
 * Step 6 for one user: a digest that was only joined is rewritten by the model. A digest of one short line is left as it
 * is. The row is written only if it is still the one that was read (a night-time call may have folded into it since).
 */
export async function refineUserDigests(owner: MemoryOwner, deps: RefineDeps): Promise<{ refined: number; calls: number }> {
  let refined = 0;
  let calls = 0;
  const scope = and(eq(aiMemoryItems.userId, owner.userId), eq(aiMemoryItems.userType, owner.userType));
  const digests = await db
    .select({ id: aiMemoryItems.id, content: aiMemoryItems.content, metadata: aiMemoryItems.metadata })
    .from(aiMemoryItems)
    .where(and(scope, eq(aiMemoryItems.status, "active"), eq(aiMemoryItems.section, "episode")))
    .limit(60);
  for (const digest of digests) {
    const month = digestMonth(digest);
    const meta = metaOf(digest);
    if (!month || meta.refine !== true) continue;
    const source = bareText(String(digest.content));
    let text: string | null = null;
    if (Number(meta.count ?? 0) > 1 && source.length >= 120) {
      if (deps.budget.calls <= 0) continue;
      deps.budget.calls -= 1;
      calls += 1;
      text = await deps.ask(owner, month, source);
      if (!text) continue;
    }
    const content = text ? digestContent(month, text) : String(digest.content);
    const metadata = { ...meta, refine: false, method: text ? "model" : "joined" };
    const written = await withMemoryOwnerLock(owner, async (tx) => {
      const [current] = await tx
        .select({ content: aiMemoryItems.content })
        .from(aiMemoryItems)
        .where(and(scope, eq(aiMemoryItems.id, digest.id), eq(aiMemoryItems.status, "active")))
        .limit(1);
      if (!current || current.content !== digest.content) return false;
      await tx
        .update(aiMemoryItems)
        .set({ content, contentHash: contentHash(content), metadata })
        .where(and(scope, eq(aiMemoryItems.id, digest.id)));
      return true;
    });
    if (written && text) refined += 1;
  }
  return { refined, calls };
}

/** Step 7: rows nobody can see any more, deleted with their vectors once they are past the retention days. */
export async function purgeInactiveMemories(now: Date, retentionDays: number, batch = 500): Promise<number> {
  const cutoff = new Date(now.getTime() - retentionDays * DAY_MS);
  let purged = 0;
  for (let round = 0; round < 20; round += 1) {
    const rows = await db
      .select({ id: aiMemoryItems.id, userId: aiMemoryItems.userId, userType: aiMemoryItems.userType })
      .from(aiMemoryItems)
      .where(and(inArray(aiMemoryItems.status, ["replaced", "done", "expired", "merged"]), lt(aiMemoryItems.updatedAt, cutoff)))
      .orderBy(aiMemoryItems.id)
      .limit(batch);
    if (!rows.length) break;
    const byOwner = new Map<string, { owner: MemoryOwner; ids: number[] }>();
    for (const row of rows) {
      const key = `${row.userType}:${row.userId}`;
      const entry = byOwner.get(key) ?? { owner: { userId: row.userId, userType: row.userType }, ids: [] };
      entry.ids.push(row.id);
      byOwner.set(key, entry);
    }
    for (const { owner, ids } of byOwner.values()) {
      await db.transaction((tx) => deleteMemoryRows(tx, owner, ids));
    }
    purged += rows.length;
    if (rows.length < batch) break;
  }
  return purged;
}

type OwnerRow = { user_id: number; user_type: string };

const CANDIDATE_BATCH_CAP = 50_000;

/**
 * The users the pass should look at tonight, at most `max` in deterministic `(userType, userId)` order (optionally
 * starting strictly after `after`): those with something to expire, over a cap, a payday or income memory still to
 * move, a digest to rewrite, or a change in the last day and a half. A user none of these reaches has nothing the
 * writers' own cap enforcement did not already settle.
 */
export async function candidateUsers(
  now: Date,
  limits: MemoryLimits,
  max: number,
  after?: MemoryOwner,
): Promise<MemoryOwner[]> {
  const found = new Map<string, MemoryOwner>();
  const add = (rows: OwnerRow[]) => {
    for (const row of rows) {
      found.set(`${row.user_type}:${row.user_id}`, { userId: Number(row.user_id), userType: String(row.user_type) });
    }
  };
  const cursor = after
    ? sql` AND (user_type > ${after.userType} OR (user_type = ${after.userType} AND user_id > ${after.userId}))`
    : sql``;
  const run = async (query: ReturnType<typeof sql>) =>
    ((await db.execute(query)) as unknown as [OwnerRow[]])[0] ?? [];
  const routedSlots = Object.keys(PROFILE_ROUTES);

  add(await run(sql`SELECT DISTINCT user_id, user_type FROM ai_memory_items
    WHERE status = 'active' AND section = 'episode' AND JSON_EXTRACT(metadata, '$.refine') = TRUE${cursor}
    ORDER BY user_type ASC, user_id ASC LIMIT ${max}`));
  add(await run(sql`SELECT DISTINCT user_id, user_type FROM ai_memory_items
    WHERE status = 'active' AND JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.slot')) IN (${sql.join(routedSlots.map((slot) => sql`${slot}`), sql`, `)})
      AND JSON_EXTRACT(metadata, '$.profileConflict') IS NULL${cursor}
    ORDER BY user_type ASC, user_id ASC LIMIT ${max}`));
  add(await run(sql`SELECT DISTINCT user_id, user_type FROM ai_memory_items
    WHERE status = 'active' AND valid_until < ${now}${cursor}
    ORDER BY user_type ASC, user_id ASC LIMIT ${max}`));
  for (const section of MEMORY_SECTIONS) {
    const cap = capOf(section, limits);
    if (cap === null) continue;
    add(await run(sql`SELECT user_id, user_type FROM ai_memory_items
      WHERE status = 'active' AND section = ${section}${cursor}
      GROUP BY user_type, user_id HAVING COUNT(*) > ${cap}
      ORDER BY user_type ASC, user_id ASC LIMIT ${max}`));
  }
  add(await run(sql`SELECT DISTINCT user_id, user_type FROM ai_memory_items
    WHERE status = 'active' AND updated_at >= ${new Date(now.getTime() - 36 * 3_600_000)}${cursor}
    ORDER BY user_type ASC, user_id ASC LIMIT ${max}`));
  return [...found.values()]
    .sort((a, b) => (a.userType < b.userType ? -1 : a.userType > b.userType ? 1 : a.userId - b.userId))
    .slice(0, max);
}

export interface ConsolidationTotals {
  users: number;
  failed: number;
  remaining: number;
  expired: number;
  closedFollowups: number;
  contradicted: number;
  duplicated: number;
  reclassified: number;
  routed: number;
  retired: number;
  conflicts: number;
  evicted: number;
  folded: number;
  digestsWritten: number;
  digestsDropped: number;
  refined: number;
  modelCalls: number;
  purged: number;
}

const CONSOLIDATION_TIME_BUDGET_MS = 5 * 60_000;

export interface ConsolidationOptions {
  now?: Date;
  /** Run whatever the hour (a test, or an admin starting it). */
  force?: boolean;
  ask?: DigestAsk;
  timeBudgetMs?: number;
  isStopping?: () => boolean;
  batchCap?: number;
}

/**
 * The job. Returns null when it did not run (switched off, or not the admin's hour); otherwise the counts. Loads
 * candidates in bounded, cursor-ordered batches within a time budget and reports remaining users (or a non-zero lower
 * bound when stopped after a full page) on early stop without re-scanning during shutdown.
 */
export async function runMemoryConsolidation(options: ConsolidationOptions = {}): Promise<ConsolidationTotals | null> {
  const now = options.now ?? new Date();
  const settings = await getSystemSettings();
  if (settings.memory_consolidation_enabled === "false") return null;
  const hour = Number(settings.memory_consolidation_hour);
  const wanted = Number.isInteger(hour) && hour >= 0 && hour <= 23 ? hour : 3;
  if (!options.force && Number(businessTimeLabel(now).slice(11, 13)) !== wanted) return null;

  const limits = memoryLimitsFrom(settings);
  const batchCap = Math.max(1, options.batchCap ?? CANDIDATE_BATCH_CAP);
  const budget = { calls: Math.min(500, Math.max(0, Number(settings.memory_digest_max_calls) || 0)) };
  const deadline = Date.now() + (options.timeBudgetMs ?? CONSOLIDATION_TIME_BUDGET_MS);
  const isStopping = options.isStopping ?? schedulerIsStopping;
  const totals: ConsolidationTotals = {
    users: 0,
    failed: 0,
    remaining: 0,
    expired: 0,
    closedFollowups: 0,
    contradicted: 0,
    duplicated: 0,
    reclassified: 0,
    routed: 0,
    retired: 0,
    conflicts: 0,
    evicted: 0,
    folded: 0,
    digestsWritten: 0,
    digestsDropped: 0,
    refined: 0,
    modelCalls: 0,
    purged: 0,
  };

  let cursor: MemoryOwner | undefined;
  let stoppedEarly = false;

  for (;;) {
    if (isStopping() || Date.now() >= deadline) {
      stoppedEarly = true;
      if (cursor !== undefined) {
        // Finished a full batchCap page and stopped before checking for more pages: report a non-zero lower bound.
        totals.remaining = Math.max(totals.remaining, 1);
      }
      break;
    }
    const candidates = await candidateUsers(now, limits, batchCap, cursor);
    if (candidates.length === 0) break;

    for (let i = 0; i < candidates.length; i += 1) {
      if (isStopping() || Date.now() >= deadline) {
        totals.remaining = Math.max(1, candidates.length - i);
        stoppedEarly = true;
        break;
      }
      const owner = candidates[i];
      try {
        const counts = await consolidateUser(owner, limits, now);
        totals.users += 1;
        totals.expired += counts.expired;
        totals.closedFollowups += counts.closedFollowups;
        totals.contradicted += counts.contradicted;
        totals.duplicated += counts.duplicated;
        totals.reclassified += counts.reclassified;
        totals.routed += counts.routed;
        totals.retired += counts.retired;
        totals.conflicts += counts.conflicts;
        totals.evicted += counts.caps.evicted;
        totals.folded += counts.caps.folded;
        totals.digestsWritten += counts.caps.digestsWritten;
        totals.digestsDropped += counts.caps.digestsDropped;
        // A person whose yes to AI reading does not hold keeps the joined text, and takes none of the night's model calls.
        const agreed = await hasAiConsent({ id: owner.userId, type: owner.userType });
        const refine = agreed ? await refineUserDigests(owner, { ask: options.ask ?? askDigestModel, budget }) : { refined: 0, calls: 0 };
        totals.refined += refine.refined;
        totals.modelCalls += refine.calls;
        await invalidateMemoryUserCache(owner.userId, owner.userType).catch(() => undefined);
      } catch (error) {
        totals.failed += 1;
        log.warn({ event: "memory.consolidation_user_failed", err: error }, "A user's memory was not consolidated");
      }
    }
    if (stoppedEarly || candidates.length < batchCap) break;
    cursor = candidates[candidates.length - 1];
  }

  if (!isStopping() && Date.now() < deadline) {
    totals.purged = await purgeInactiveMemories(now, limits.inactiveRetentionDays).catch((error: unknown) => {
      log.warn({ event: "memory.purge_failed", err: error }, "Old memories were not purged");
      return 0;
    });
  }
  log.info({ event: "memory.consolidated", ...totals }, "Memory consolidated");
  return totals;
}
