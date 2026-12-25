/**
 * The Google projects live calls run on (decision 0086). Measured on gemini-4-live with a free key (2026-12-20):
 *
 * - a project holds 7 Live sessions at once and refuses the 8th (close 1011, "exceeded your current quota"); the cap
 *   is on sessions open, not on sessions started, and a seat freed while the project is full may not come back at
 *   once, so a project takes at most `maxCalls` (5 by default);
 * - the project's input tokens a minute count NEW input (the session's instruction, the user's speech, tool results,
 *   context updates), not the context each response re-reads; passing it closes calls already live (1011), so a
 *   project stops taking calls when its last minute reaches 80% of the limit;
 * - a resumption handle works even while the project is full.
 *
 * A call is admitted to the active project with the smallest share of its seats taken (then the fewest tokens this
 * minute, then the admin's priority, then by chance) and stays on it for its whole life, its resumptions included: the
 * project is kept per call in shared state. Capacity is the sum of the projects, so a new row is new lines (decision
 * 0089). A quota refusal pauses its project; any other failure makes it the last choice for a while, because a project
 * that fails calls looks empty and would draw every new one. Either way the call continues elsewhere.
 *
 * With no project in `voice_projects`, the admin's `ai_api_key` (and `ai_api_key_2` when the first cannot open a
 * session) is one project, `default`, with the seats `admissionLimits` gives: the behaviour before projects existed.
 */
import { asc, eq } from "drizzle-orm";
import { voiceProjects } from "../../../../db/schema";
import { env } from "../../../lib/env";
import { createLogger } from "../../../lib/log";
import { openProviderKey } from "../../../lib/provider-key-crypto";
import { getRedisClient, stateDel, stateGet, stateSet } from "../../../lib/redis-client";
import { getSystemSettings } from "../../../lib/settings-cache";
import { db } from "../../../queries/connection";
import { rearmAlert } from "../../admin-alerts";
import { GEMINI_LIVE_URL, isKeyRefusal } from "../engine/gemini-live";
import type { EngineUsage } from "../engine/types";
import { keyAlert, reportFault, type ProjectFailure } from "./project-faults";
import {
  admissionLimits,
  admitCall,
  breakerState,
  clearBreaker,
  releaseCall,
  seatsInUse,
  tripBreaker,
  type AdmissionRefusal,
} from "./admission";

const log = createLogger("voice-projects");

export interface VoiceProject {
  /** `p<row id>`, or `default` for the admin's settings keys. */
  id: string;
  label: string;
  /** Keys to try in order; a project row has one, `default` has the admin's first and second. */
  keys: string[];
  tier: "free" | "paid";
  /** A free row of `voice_projects`: it costs nothing, so its calls are not held to the dollar caps. */
  free: boolean;
  audience: ProjectAudience;
  /** Takes new calls: on, and Google has not refused its key. A call already on it stays either way. */
  open: boolean;
  maxCalls: number;
  inputTpm: number;
  priority: number;
}

export type ProjectAudience = "all" | "paid_plans" | "free_plan";

/** What decides which projects a user's call may use. */
export interface ProjectAccess {
  plan: string;
  /** Staff may call on any project; anyone else on a free one only while the admin lets everyone (`callsOnUnpaid`). */
  staff?: boolean;
  /** Only free projects: the user's dollar cap is used up, and those cost nothing. */
  freeOnly?: boolean;
}

/** New input tokens a call is expected to send in its first minute (the session's instruction and opening). */
export const FIRST_MINUTE_TOKENS = 5_000;
/** Share of a project's input tokens a minute above which it takes no new call. */
export const TPM_HEADROOM = 0.8;
const PROJECTS_TTL_MS = 10_000;
const STICKY_TTL_S = 3 * 60 * 60;
const BUCKET_MS = 5_000;
const WINDOW_BUCKETS = 12;
/** Projects a new call tries for an evenly shared seat before it takes any seat left. */
const FAIR_TRIES = 8;

// ─── The projects ─────────────────────────────────────────────────────

interface LoadedProjects {
  at: number;
  /** The open projects, or `default` when no row is active. */
  projects: VoiceProject[];
  /** Every row with a readable key, open or not, and `default`. */
  all: VoiceProject[];
  /** Rows the admin has on, whatever their keys say. */
  activeRows: number;
}

let cache: LoadedProjects | null = null;
let loading: Promise<LoadedProjects> | null = null;

/** Forgets this process's copy of the projects (after an admin change); other servers reload within 10 seconds. */
export function invalidateVoiceProjects(): void {
  cache = null;
  loading = null;
}

export function defaultProject(settings: Record<string, string | undefined>): VoiceProject {
  const limits = admissionLimits(settings);
  const tpm = Number.parseInt(String(settings.voice_standard_input_tpm ?? ""), 10);
  return {
    id: "default",
    label: "default",
    keys: [settings.ai_api_key || env.GEMINI_API_KEY || "", settings.ai_api_key_2 || ""].filter(Boolean),
    // The admin's own keys count as unpaid until the admin says their Google project is billed.
    tier: settings.voice_settings_keys_paid === "true" ? "paid" : "free",
    // Whichever it is, their calls are held to the dollar caps.
    free: false,
    audience: "all",
    open: true,
    maxCalls: limits.unavailable ? 0 : limits.poolMax,
    inputTpm: Number.isFinite(tpm) && tpm > 0 ? tpm : 0,
    priority: 0,
  };
}

/** The open projects with a readable key, or the `default` project when there are no active rows. */
export async function loadVoiceProjects(now = Date.now()): Promise<VoiceProject[]> {
  return (await loadProjects(now)).projects;
}

async function loadProjects(now = Date.now()): Promise<LoadedProjects> {
  if (cache && now - cache.at < PROJECTS_TTL_MS) return cache;
  // A burst of calls at the end of the ten seconds reads the rows once.
  if (loading) return loading;
  const mine = readProjects(now);
  loading = mine;
  try {
    const loaded = await mine;
    // An admin change meanwhile dropped this read: it is answered with, not kept.
    if (loading === mine) cache = loaded;
    return loaded;
  } finally {
    if (loading === mine) loading = null;
  }
}

async function readProjects(now: number): Promise<LoadedProjects> {
  const last = cache;
  const settings = await getSystemSettings();
  let all: VoiceProject[] = [];
  let activeRows = 0;
  try {
    const rows = await db
      .select()
      .from(voiceProjects)
      .orderBy(asc(voiceProjects.priority), asc(voiceProjects.id));
    for (const row of rows) {
      if (row.isActive) activeRows += 1;
      const opened = openProviderKey(row.apiKeyEncrypted);
      if (!opened.key) {
        log.warn({ event: "voice.project_key_unreadable", projectId: row.id }, "A voice project's key does not open");
        continue;
      }
      all.push({
        id: `p${row.id}`,
        label: row.label,
        keys: [opened.key],
        tier: row.tier === "paid" ? "paid" : "free",
        free: row.tier !== "paid",
        audience: row.audience === "paid_plans" || row.audience === "free_plan" ? row.audience : "all",
        open: row.isActive && !row.keyErrorAt,
        maxCalls: Math.max(0, row.maxCalls),
        inputTpm: Math.max(0, row.inputTpm),
        priority: row.priority,
      });
    }
  } catch (err) {
    log.warn({ event: "voice.projects_load_failed", err }, "Voice projects not loaded");
    // The projects known a moment ago are right; the settings key would take live calls off their projects.
    if (last) return { ...last, at: now };
    all = [];
    activeRows = 0;
  }
  const fallback = defaultProject(settings);
  // Active projects whose keys Google refuses do not hand their calls to the settings key: the admin chose projects.
  const projects = activeRows > 0 ? all.filter((p) => p.open) : [fallback];
  return { at: now, projects, all: [...all, fallback], activeRows };
}

/** The seat pool of a model on a project; `default` keeps the model's own pool, as before projects existed. */
export const projectPool = (model: string, projectId: string) => (projectId === "default" ? model : `${model}#${projectId}`);

/** The breaker of a project that failed calls for a reason other than quota: while it runs, the project is chosen last. */
const troublePool = (model: string, projectId: string) => `${projectPool(model, projectId)}!trouble`;

// ─── New input tokens a minute, per project ──────────────────────────

const meterKey = (projectId: string, bucket: number) => `voice:meter:${projectId}:${bucket}`;
const memoryMeter = new Map<string, number>();

/** Adds new input tokens to the project's current five-second bucket. */
export async function recordProjectInput(projectId: string, tokens: number, now = Date.now()): Promise<void> {
  if (!(tokens > 0)) return;
  const key = meterKey(projectId, Math.floor(now / BUCKET_MS));
  const client = await getRedisClient();
  if (client) {
    try {
      await client.multi().incrBy(key, Math.round(tokens)).pExpire(key, (WINDOW_BUCKETS + 2) * BUCKET_MS).exec();
      return;
    } catch {
      // Fall through to this process.
    }
  }
  memoryMeter.set(key, (memoryMeter.get(key) ?? 0) + Math.round(tokens));
  if (memoryMeter.size > 5_000) memoryMeter.delete(memoryMeter.keys().next().value!);
}

/** The project's new input tokens over the last minute. */
export async function projectInputLastMinute(projectId: string, now = Date.now()): Promise<number> {
  const current = Math.floor(now / BUCKET_MS);
  const keys = Array.from({ length: WINDOW_BUCKETS }, (_, i) => meterKey(projectId, current - i));
  const client = await getRedisClient();
  if (client) {
    try {
      const values = await client.mGet(keys);
      return values.reduce((sum, value) => sum + (Number(value) || 0), 0);
    } catch {
      // Fall through.
    }
  }
  return keys.reduce((sum, key) => sum + (memoryMeter.get(key) ?? 0), 0);
}

/**
 * New input of each response, from the provider's counts: what this response read, less what the previous response
 * read and said (both are context now). The first response of a session counts whole. A context that shrank (the
 * window trimmed it) counts nothing that response.
 */
export class InputCounter {
  private previous: { prompt: number; response: number } | null = null;

  take(usage: Pick<EngineUsage, "promptTotal" | "responseTotal">): number {
    const prompt = Math.max(0, usage.promptTotal || 0);
    const fresh = this.previous ? Math.max(0, prompt - this.previous.prompt - this.previous.response) : prompt;
    this.previous = { prompt, response: Math.max(0, usage.responseTotal || 0) };
    return fresh;
  }

  /** A new session starts (a fresh connection that is not a resumption): its first response counts whole. */
  reset(): void {
    this.previous = null;
  }
}

// ─── Which project a call is on ───────────────────────────────────────

const stickyKey = (callId: string) => `voice:project:${callId}`;

export async function projectOfCall(callId: string): Promise<string | null> {
  return stateGet(stickyKey(callId)).catch(() => null);
}

async function keepProject(callId: string, projectId: string): Promise<void> {
  await stateSet(stickyKey(callId), STICKY_TTL_S, projectId).catch(() => undefined);
}

/** The keys the call's engine opens its sessions with. */
export async function keysForCall(callId: string): Promise<string[]> {
  const { projects, all } = await loadProjects();
  const id = await projectOfCall(callId);
  return (all.find((p) => p.id === id) ?? projects[0])?.keys ?? [];
}

// ─── Admission ────────────────────────────────────────────────────────

export interface CallSeat {
  model: string;
  callId: string;
  user: { id: number; type: string };
}

export type ProjectAdmission =
  | { ok: true; project: VoiceProject; inUse: number }
  | { ok: false; reason: AdmissionRefusal; inUse: number; retryAfterMs?: number };

interface Candidate {
  project: VoiceProject;
  inUse: number;
  input: number;
  /** It failed a call lately: used only when no other project has room. */
  troubled?: boolean;
}

/**
 * Order of preference: projects that did not fail lately, then the smallest share of seats taken (so a project of five
 * and one of a hundred fill together), the fewest tokens this minute, the admin's priority, and chance between equals.
 */
export function rankProjects(candidates: Candidate[]): Candidate[] {
  const chance = new Map(candidates.map((c) => [c, Math.random()]));
  return candidates
    .filter((c) => c.project.maxCalls > 0 && c.inUse < c.project.maxCalls)
    .filter((c) => c.project.inputTpm <= 0 || c.input + FIRST_MINUTE_TOKENS <= c.project.inputTpm * TPM_HEADROOM)
    .sort(
      (a, b) =>
        Number(a.troubled ?? false) - Number(b.troubled ?? false) ||
        a.inUse / a.project.maxCalls - b.inUse / b.project.maxCalls ||
        a.input / Math.max(1, a.project.inputTpm) - b.input / Math.max(1, b.project.inputTpm) ||
        a.project.priority - b.project.priority ||
        chance.get(a)! - chance.get(b)!,
    );
}

/** Whether calls may run where Google is not paid and may use what is said: everyone's, or only the staff's. */
export function callsOnUnpaid(settings: Record<string, string | undefined>, staff: boolean | undefined): boolean {
  return staff === true || settings.voice_free_projects_for !== "staff";
}

export const isVoiceStaff = (role: string | null | undefined) => role === "admin" || role === "moderator";

const onPaidPlan = (plan: string) => plan === "pro" || plan === "ultra";

/** Whether the project takes the public's calls, or only the staff's (`callsOnUnpaid`). */
const takesPublic = (project: VoiceProject, settings: Record<string, string | undefined>) => project.tier === "paid" || callsOnUnpaid(settings, false);

/** The projects a user's call may use now. */
function allowedProjects(projects: VoiceProject[], access: ProjectAccess | undefined, settings: Record<string, string | undefined>): VoiceProject[] {
  if (!access) return projects;
  const unpaid = callsOnUnpaid(settings, access.staff);
  return projects.filter(
    (p) => (unpaid || p.tier === "paid") && (p.audience === "all" || (p.audience === "paid_plans") === onPaidPlan(access.plan)) && (p.free || !access.freeOnly),
  );
}

/**
 * Takes (or renews) the call's seat. A call already on a project renews its seat there (`live` calls pass a tripped
 * breaker, as before); a new call goes to the best project with room. `access` keeps the call to the projects its user may use.
 */
export async function admitToProject(
  seat: CallSeat,
  options: { live?: boolean; access?: ProjectAccess } = {},
  now = Date.now(),
): Promise<ProjectAdmission> {
  const settings = await getSystemSettings();
  const loaded = await loadProjects(now);
  const userMax = admissionLimits(settings).userMax;
  const request = (project: VoiceProject) => ({ pool: projectPool(seat.model, project.id), callId: seat.callId, user: seat.user });

  const keptId = await projectOfCall(seat.callId);
  const kept = loaded.all.find((p) => p.id === keptId);
  // A project turned off (or whose key broke) keeps the calls already on it; a call not yet live leaves it.
  if (kept && (kept.open || options.live)) {
    const result = await admitCall(request(kept), { poolMax: kept.maxCalls, userMax }, now, options);
    if (result.ok) return { ok: true, project: kept, inUse: result.inUse };
    if (options.live || result.reason === "user_busy") return result;
    // A call not yet live whose project filled up or paused may take another one.
  }

  let projects = allowedProjects(loaded.projects, options.access, settings);
  const refuse = (reason: AdmissionRefusal, inUse: number, retryAfterMs?: number): ProjectAdmission => ({
    ok: false,
    reason,
    inUse,
    ...(retryAfterMs ? { retryAfterMs } : {}),
  });
  if (projects.length === 0) return refuse("unavailable", 0);

  const seats = await seatsInUse(loaded.projects.map((p) => projectPool(seat.model, p.id)), now);
  const total = Object.values(seats).reduce((a, b) => a + b, 0);
  // Seats kept for Pro and Ultra: a free-plan call that is not under way leaves them alone.
  const reserved = Number.parseInt(String(settings.voice_reserved_paid_seats ?? "0"), 10) || 0;
  if (reserved > 0 && !options.live && options.access && !onPaidPlan(options.access.plan)) {
    // Only seats a paid plan's call could take are kept for one.
    const forPaid = (p: VoiceProject) => p.audience !== "free_plan" && takesPublic(p, settings);
    const left = loaded.projects
      .filter(forPaid)
      .reduce((n, p) => n + Math.max(0, p.maxCalls - (seats[projectPool(seat.model, p.id)] ?? 0)), 0);
    // A project no paid plan's call may use holds nobody else's seat.
    const own = projects.filter((p) => !forPaid(p));
    if (left <= reserved && own.length === 0) return refuse("pool_full", total);
    if (left <= reserved) projects = own;
  }

  let retryAfterMs: number | undefined;
  const open: Candidate[] = [];
  const pausedCandidates: Candidate[] = [];
  // All at once: with a hundred projects, one after another would keep every caller waiting on hundreds of reads.
  const states = await Promise.all(
    projects.map((project) =>
      Promise.all([
        breakerState(projectPool(seat.model, project.id), now),
        breakerState(troublePool(seat.model, project.id), now),
        projectInputLastMinute(project.id, now),
      ]),
    ),
  );
  for (const [i, project] of projects.entries()) {
    const [breaker, trouble, input] = states[i];
    const candidate = { project, inUse: seats[projectPool(seat.model, project.id)] ?? 0, input, troubled: Boolean(trouble) };
    if (breaker) {
      retryAfterMs = Math.min(retryAfterMs ?? Infinity, breaker.retryAfterMs);
      pausedCandidates.push(candidate);
    } else open.push(candidate);
  }
  if (projects.length === 1 && projects[0].maxCalls === 0) return refuse("unavailable", 0);
  // A paused project takes no new call; a live call that has to move tries it only when every project is paused.
  const candidates = open.length === 0 && options.live ? pausedCandidates : open;

  const ranked = rankProjects(candidates);
  // Callers of the same moment all read the same counts. The first tries only take a seat nobody took since, so ten
  // callers land on ten projects instead of filling the first two; after that, any seat left.
  const tries = [
    ...ranked.filter((c) => !c.troubled).slice(0, FAIR_TRIES).map((c) => ({ project: c.project, poolMax: c.inUse + 1 })),
    ...ranked.map((c) => ({ project: c.project, poolMax: c.project.maxCalls })),
  ];
  for (const { project, poolMax } of tries) {
    const result = await admitCall(request(project), { poolMax, userMax }, now, options);
    if (result.ok) {
      if (kept && kept.id !== project.id) await releaseCall(request(kept), { keepUser: true });
      await keepProject(seat.callId, project.id);
      return { ok: true, project, inUse: result.inUse };
    }
    if (result.reason === "user_busy") return result;
  }
  return open.length === 0 ? refuse("provider_quota", total, retryAfterMs) : refuse("pool_full", total);
}

/** Gives the call's seat back; `keepUser` when the call goes on (it moves to another model's pool). */
export async function releaseProjectSeat(seat: CallSeat, options: { keepUser?: boolean } = {}): Promise<void> {
  const id = await projectOfCall(seat.callId);
  const { all } = await loadProjects();
  const ids = id ? [id] : all.map((p) => p.id);
  await Promise.all(ids.map((projectId) => releaseCall({ pool: projectPool(seat.model, projectId), callId: seat.callId, user: seat.user }, options)));
  if (!options.keepUser) await stateDel(stickyKey(seat.callId)).catch(() => undefined);
}

/**
 * The call's project failed it. For quota, new calls stop going there for a while; for its key, the project closes until
 * the admin changes or tests the key; for anything else (no answer, an error of Google's, a dropped line), new calls
 * choose it last for a while. The admins are told which project and what kind. The call leaves the project; `true` when
 * it may take a seat on another one (a new session that continues the call), `false` on the settings keys, which have
 * no other.
 */
export async function projectRefused(seat: CallSeat, failure: ProjectFailure): Promise<boolean> {
  const id = (await projectOfCall(seat.callId)) ?? "default";
  const pool = projectPool(seat.model, id);
  const [{ all }, seats, input] = await Promise.all([loadProjects(), seatsInUse([pool]), projectInputLastMinute(id)]);
  const project = all.find((p) => p.id === id);
  let heldMs = 0;
  if (failure.kind === "quota") heldMs = await tripBreaker(pool);
  else if (failure.kind === "fault" && id !== "default") heldMs = await tripBreaker(troublePool(seat.model, id));
  void reportFault(
    {
      id,
      label: id === "default" ? "مفتاح إعداد الذكاء" : (project?.label ?? id),
      inUse: seats[pool] ?? 0,
      maxCalls: project?.maxCalls ?? 0,
      input,
      inputTpm: project?.inputTpm ?? 0,
    },
    failure,
    heldMs,
  ).catch((err) => log.warn({ event: "voice.fault_not_reported", projectId: id, err }, "A project's fault did not reach the admins"));
  if (id === "default") return false;
  if (failure.kind === "key") {
    await markProjectKey(Number(id.slice(1)), "refused").catch((err) =>
      log.warn({ event: "voice.project_key_mark_failed", projectId: id, err }, "A refused project key was not marked"),
    );
  }
  await releaseCall({ pool: projectPool(seat.model, id), callId: seat.callId, user: seat.user }, { keepUser: true });
  await stateDel(stickyKey(seat.callId)).catch(() => undefined);
  return true;
}

/** The project's key was changed, or tested and works: its pauses end, and a new refusal of its key is news again. */
export async function clearProjectTrouble(rowId: number, model: string): Promise<void> {
  const id = `p${rowId}`;
  await Promise.all([clearBreaker(projectPool(model, id)), clearBreaker(troublePool(model, id)), rearmAlert(keyAlert(id))]);
}

/** Closes a project to calls after Google refused its key, or opens it again (`null`) when the key works. */
export async function markProjectKey(rowId: number, error: string | null): Promise<void> {
  await db
    .update(voiceProjects)
    .set({ keyError: error, keyErrorAt: error ? new Date() : null })
    .where(eq(voiceProjects.id, rowId));
  invalidateVoiceProjects();
}

// ─── For the admin console ───────────────────────────────────────────

export interface ProjectStatus {
  id: string;
  inUse: number;
  inputLastMinute: number;
  /** Takes no new call this long, after a quota refusal. */
  pausedForMs: number;
  /** Chosen last this long, after it failed calls for another reason. */
  troubledForMs: number;
}

export interface PoolHealth {
  /**
   * `down`: no project takes a new call; `full`: every seat is taken; `tight`: 80% of the seats or more are; `faulty`:
   * calls go through, but a project is paused, failing or out; `ok`.
   */
  state: "ok" | "faulty" | "tight" | "full" | "down";
  /** Projects that take calls (or `default` alone), and how many the admin has on. */
  open: number;
  active: number;
  /** The seats of the open projects: what can run at once. */
  seats: number;
  inUse: number;
  /** New calls that would get in now, pauses and tokens counted. */
  free: number;
  paused: number;
  /** Open projects with seats left whose tokens this minute are spent. */
  tokenFull: number;
  troubled: number;
  /** On, but Google refused the key or it does not open. */
  broken: number;
  /** Open projects that take only the staff's calls: they and their calls are in none of the numbers above but `active`. */
  staffOnly: number;
}

/** The public's lines as a whole, for the admin's page, the alerts and the people who wait. */
export async function poolHealth(model: string, now = Date.now()): Promise<PoolHealth> {
  const [{ projects: opened, all, activeRows }, settings] = await Promise.all([loadProjects(now), getSystemSettings()]);
  const projects = opened.filter((p) => takesPublic(p, settings));
  const staffOnly = new Set(all.filter((p) => !takesPublic(p, settings)).map((p) => p.id));
  const statuses = new Map((await projectStatuses(model, now)).map((s) => [s.id, s]));
  const inUse = [...statuses.values()].reduce((n, s) => n + (staffOnly.has(s.id) ? 0 : s.inUse), 0);
  const health = {
    open: projects.length, active: activeRows, seats: 0, inUse, free: 0, paused: 0, tokenFull: 0, troubled: 0,
    broken: Math.max(0, activeRows - opened.length), staffOnly: opened.length - projects.length,
  };
  for (const project of projects) {
    const status = statuses.get(project.id)!;
    health.seats += project.maxCalls;
    if (status.pausedForMs > 0) {
      health.paused += 1;
      continue;
    }
    if (status.troubledForMs > 0) health.troubled += 1;
    const left = Math.max(0, project.maxCalls - status.inUse);
    if (project.inputTpm > 0 && status.inputLastMinute + FIRST_MINUTE_TOKENS > project.inputTpm * TPM_HEADROOM) {
      if (left > 0) health.tokenFull += 1;
      continue;
    }
    health.free += left;
  }
  const state =
    health.seats === 0 || health.paused === health.open
      ? "down"
      : health.free === 0
        ? "full"
        : inUse >= health.seats * 0.8
          ? "tight"
          : health.paused + health.troubled + health.broken > 0
            ? "faulty"
            : "ok";
  return { state, ...health };
}

/** Seats, tokens this minute and breaker of every project (the closed ones too: calls may still be on them), for one model. */
export async function projectStatuses(model: string, now = Date.now()): Promise<ProjectStatus[]> {
  const { all: projects } = await loadProjects(now);
  const seats = await seatsInUse(projects.map((p) => projectPool(model, p.id)), now);
  return Promise.all(
    projects.map(async (p) => {
      const [input, paused, troubled] = await Promise.all([
        projectInputLastMinute(p.id, now),
        breakerState(projectPool(model, p.id), now),
        breakerState(troublePool(model, p.id), now),
      ]);
      return {
        id: p.id,
        inUse: seats[projectPool(model, p.id)] ?? 0,
        inputLastMinute: input,
        pausedForMs: paused?.retryAfterMs ?? 0,
        troubledForMs: troubled?.retryAfterMs ?? 0,
      };
    }),
  );
}

/**
 * Opens one short Live session with `key` and closes it: whether the key works for live calls now. A full project
 * answers `provider_quota`. No words are sent, so it costs only the session's tiny instruction.
 */
export async function testLiveKey(key: string, model: string, timeoutMs = 10_000): Promise<{ ok: boolean; reason?: string; ms: number }> {
  const { default: WebSocket } = await import("ws");
  const started = Date.now();
  return new Promise((resolve) => {
    const ws = new WebSocket(GEMINI_LIVE_URL, { headers: { "x-goog-api-key": key }, handshakeTimeout: timeoutMs });
    let settled = false;
    const finish = (ok: boolean, reason?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.removeAllListeners();
      ws.on("error", () => undefined);
      ws.close();
      resolve({ ok, ...(reason ? { reason } : {}), ms: Date.now() - started });
    };
    const timer = setTimeout(() => finish(false, "timeout"), timeoutMs);
    ws.on("open", () =>
      ws.send(JSON.stringify({ setup: { model: `models/${model}`, generationConfig: { responseModalities: ["AUDIO"] }, systemInstruction: { parts: [{ text: "Say ok." }] } } })),
    );
    ws.on("message", (raw) => {
      const text = raw.toString();
      if (text.includes("setupComplete")) finish(true);
      else if (text.includes("\"error\"")) finish(false, /quota|RESOURCE_EXHAUSTED/i.test(text) ? "provider_quota" : "provider_error");
    });
    ws.on("unexpected-response", (_request, response) => {
      response.resume();
      finish(false, response.statusCode === 429 ? "provider_quota" : response.statusCode === 401 || response.statusCode === 403 ? "provider_key" : `http_${response.statusCode ?? 0}`);
    });
    ws.on("close", (code, reason) => finish(false, /quota/i.test(String(reason)) ? "provider_quota" : isKeyRefusal(String(reason)) ? "provider_key" : `closed_${code}`));
    ws.on("error", () => finish(false, "transport_error"));
  });
}


/** For tests: forget the cached projects and this process's meter. */
export function resetProjectMemory(): void {
  invalidateVoiceProjects();
  memoryMeter.clear();
}
