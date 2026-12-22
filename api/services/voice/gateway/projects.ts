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
 * Calls on a free project need the user's agreement (decision 0087), and a project may take only some plans.
 *
 * A call is admitted to the active project with the most free seats (then the fewest tokens this minute, then the
 * admin's priority) and stays on it for its whole life, its resumptions included: the project is kept per call in
 * shared state. A quota refusal trips that project's breaker and lets the call continue elsewhere.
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
import { GEMINI_LIVE_URL, isKeyRefusal } from "../engine/gemini-live";
import type { EngineUsage } from "../engine/types";
import { countLine } from "./line-stats";
import {
  admissionLimits,
  admitCall,
  breakerState,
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
  /** A free row of `voice_projects`: its calls need the user's agreement and are not held to the dollar caps. */
  trial: boolean;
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
  /** Asked only when a free project could take the call. */
  trialConsent: () => Promise<boolean>;
  /** Only free projects: the user's dollar cap is used up, and those cost nothing. */
  trialOnly?: boolean;
}

/** New input tokens a call is expected to send in its first minute (the session's instruction and opening). */
export const FIRST_MINUTE_TOKENS = 5_000;
/** Share of a project's input tokens a minute above which it takes no new call. */
export const TPM_HEADROOM = 0.8;
const PROJECTS_TTL_MS = 10_000;
const STICKY_TTL_S = 3 * 60 * 60;
const BUCKET_MS = 5_000;
const WINDOW_BUCKETS = 12;

// ─── The projects ─────────────────────────────────────────────────────

/** `all`: every row with a readable key, open or not; `projects`: the open ones, or `default`. */
let cache: { at: number; projects: VoiceProject[]; all: VoiceProject[] } | null = null;

/** Forgets this process's copy of the projects (after an admin change); other servers reload within 10 seconds. */
export function invalidateVoiceProjects(): void {
  cache = null;
}

export function defaultProject(settings: Record<string, string | undefined>): VoiceProject {
  const limits = admissionLimits(settings);
  const tpm = Number.parseInt(String(settings.voice_standard_input_tpm ?? ""), 10);
  return {
    id: "default",
    label: "default",
    keys: [settings.ai_api_key || env.GEMINI_API_KEY || "", settings.ai_api_key_2 || ""].filter(Boolean),
    tier: "free",
    // The admin's own keys, as before projects: which tier they are on is not recorded, so no agreement is asked.
    trial: false,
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

async function loadProjects(now = Date.now()): Promise<{ projects: VoiceProject[]; all: VoiceProject[] }> {
  if (cache && now - cache.at < PROJECTS_TTL_MS) return cache;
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
        trial: row.tier !== "paid",
        audience: row.audience === "paid_plans" || row.audience === "free_plan" ? row.audience : "all",
        open: row.isActive && !row.keyErrorAt,
        maxCalls: Math.max(0, row.maxCalls),
        inputTpm: Math.max(0, row.inputTpm),
        priority: row.priority,
      });
    }
  } catch (err) {
    log.warn({ event: "voice.projects_load_failed", err }, "Voice projects not loaded; the default project is used");
    all = [];
    activeRows = 0;
  }
  const fallback = defaultProject(settings);
  // Active projects whose keys Google refuses do not hand their calls to the settings key: the admin chose projects.
  const projects = activeRows > 0 ? all.filter((p) => p.open) : [fallback];
  cache = { at: now, projects, all: [...all, fallback] };
  return cache;
}

/** The seat pool of a model on a project; `default` keeps the model's own pool, as before projects existed. */
export const projectPool = (model: string, projectId: string) => (projectId === "default" ? model : `${model}#${projectId}`);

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
  | { ok: false; reason: AdmissionRefusal | "trial_consent"; inUse: number; retryAfterMs?: number };

interface Candidate {
  project: VoiceProject;
  inUse: number;
  input: number;
}

/** Order of preference: most free seats, then the fewest tokens this minute, then the admin's priority. */
export function rankProjects(candidates: Candidate[]): Candidate[] {
  return candidates
    .filter((c) => c.project.maxCalls > 0 && c.inUse < c.project.maxCalls)
    .filter((c) => c.project.inputTpm <= 0 || c.input + FIRST_MINUTE_TOKENS <= c.project.inputTpm * TPM_HEADROOM)
    .sort(
      (a, b) =>
        b.project.maxCalls - b.inUse - (a.project.maxCalls - a.inUse) ||
        a.input / Math.max(1, a.project.inputTpm) - b.input / Math.max(1, b.project.inputTpm) ||
        a.project.priority - b.project.priority,
    );
}

const onPaidPlan = (plan: string) => plan === "pro" || plan === "ultra";

/** The projects a user's call may use now, and whether agreeing to the trial would add some. */
async function allowedProjects(
  projects: VoiceProject[],
  settings: Record<string, string | undefined>,
  access: ProjectAccess | undefined,
): Promise<{ allowed: VoiceProject[]; needsConsent: boolean }> {
  if (!access) return { allowed: projects, needsConsent: false };
  let allowed = projects.filter((p) => p.audience === "all" || (p.audience === "paid_plans") === onPaidPlan(access.plan));
  if (access.trialOnly) allowed = allowed.filter((p) => p.trial);
  if (settings.voice_trial_consent_required === "false" || !allowed.some((p) => p.trial)) return { allowed, needsConsent: false };
  if (await access.trialConsent()) return { allowed, needsConsent: false };
  return { allowed: allowed.filter((p) => !p.trial), needsConsent: true };
}

/**
 * Takes (or renews) the call's seat. A call already on a project renews its seat there (`live` calls pass a tripped
 * breaker, as before); a new call goes to the best project with room. The admin's `voice_max_concurrent_calls` still
 * caps every project together. `access` keeps the call to the projects its user may use: a refusal of `trial_consent`
 * means a free project could take it once the user agrees.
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

  const access = await allowedProjects(loaded.projects, settings, options.access);
  const { needsConsent } = access;
  let projects = access.allowed;
  const refuse = (reason: AdmissionRefusal, inUse: number, retryAfterMs?: number): ProjectAdmission => ({
    ok: false,
    reason: needsConsent ? "trial_consent" : reason,
    inUse,
    ...(retryAfterMs ? { retryAfterMs } : {}),
  });
  if (projects.length === 0) return refuse("unavailable", 0);

  const seats = await seatsInUse(loaded.projects.map((p) => projectPool(seat.model, p.id)), now);
  const total = Object.values(seats).reduce((a, b) => a + b, 0);
  const globalCap = Number.parseInt(String(settings.voice_max_concurrent_calls ?? "0"), 10) || 0;
  // The single default project keeps its own cap through admissionLimits; the global cap is for several projects.
  const several = loaded.projects.length > 1;
  if (several && globalCap > 0 && total >= globalCap) return refuse("pool_full", total);
  // Seats kept for Pro and Ultra: a free-plan call that is not under way leaves them alone.
  const reserved = Number.parseInt(String(settings.voice_reserved_paid_seats ?? "0"), 10) || 0;
  if (reserved > 0 && !options.live && options.access && !onPaidPlan(options.access.plan)) {
    const free = loaded.projects
      .filter((p) => p.audience !== "free_plan")
      .reduce((n, p) => n + Math.max(0, p.maxCalls - (seats[projectPool(seat.model, p.id)] ?? 0)), 0);
    const left = several && globalCap > 0 ? Math.min(free, globalCap - total) : free;
    // A project only the free plan may use holds nobody else's seat.
    const own = projects.filter((p) => p.audience === "free_plan");
    if (left <= reserved && own.length === 0) return refuse("pool_full", total);
    if (left <= reserved) projects = own;
  }

  let retryAfterMs: number | undefined;
  const open: Candidate[] = [];
  const pausedCandidates: Candidate[] = [];
  for (const project of projects) {
    const breaker = await breakerState(projectPool(seat.model, project.id), now);
    const candidate = { project, inUse: seats[projectPool(seat.model, project.id)] ?? 0, input: await projectInputLastMinute(project.id, now) };
    if (breaker) {
      retryAfterMs = Math.min(retryAfterMs ?? Infinity, breaker.retryAfterMs);
      pausedCandidates.push(candidate);
    } else open.push(candidate);
  }
  if (projects.length === 1 && projects[0].maxCalls === 0) return refuse("unavailable", 0);
  // A paused project takes no new call; a live call that has to move tries it only when every project is paused.
  const candidates = open.length === 0 && options.live ? pausedCandidates : open;

  for (const { project } of rankProjects(candidates)) {
    const result = await admitCall(request(project), { poolMax: project.maxCalls, userMax }, now, options);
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
  for (const projectId of ids) {
    await releaseCall({ pool: projectPool(seat.model, projectId), callId: seat.callId, user: seat.user }, options);
  }
  if (!options.keepUser) await stateDel(stickyKey(seat.callId)).catch(() => undefined);
}

/**
 * Google refused the call a session on its project. For quota, new calls stop going there for a while; for its key,
 * the project closes until the admin changes or tests the key. The call leaves the project; `true` when it may take a
 * seat on another one (a new session that continues the call), `false` on the settings keys, which have no other.
 */
export async function projectRefused(seat: CallSeat, reason: "quota" | "key"): Promise<boolean> {
  const id = (await projectOfCall(seat.callId)) ?? "default";
  countLine(reason, id);
  if (reason === "quota") await tripBreaker(projectPool(seat.model, id));
  if (id === "default") return false;
  if (reason === "key") {
    await markProjectKey(Number(id.slice(1)), "refused").catch((err) =>
      log.warn({ event: "voice.project_key_mark_failed", projectId: id, err }, "A refused project key was not marked"),
    );
  }
  await releaseCall({ pool: projectPool(seat.model, id), callId: seat.callId, user: seat.user }, { keepUser: true });
  await stateDel(stickyKey(seat.callId)).catch(() => undefined);
  return true;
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
  pausedForMs: number;
}

/** Calls the open projects can still take now, the global cap and pauses counted. */
export async function freeSeats(model: string, now = Date.now()): Promise<{ free: number; inUse: number }> {
  const settings = await getSystemSettings();
  const projects = await loadVoiceProjects(now);
  const statuses = await projectStatuses(model, now);
  const byId = new Map(projects.map((p) => [p.id, p]));
  let free = 0;
  let inUse = 0;
  for (const status of statuses) {
    const project = byId.get(status.id);
    inUse += status.inUse;
    if (!project || status.pausedForMs > 0) continue;
    if (project.inputTpm > 0 && status.inputLastMinute + FIRST_MINUTE_TOKENS > project.inputTpm * TPM_HEADROOM) continue;
    free += Math.max(0, project.maxCalls - status.inUse);
  }
  const cap = Number.parseInt(String(settings.voice_max_concurrent_calls ?? "0"), 10) || 0;
  return { free: projects.length > 1 && cap > 0 ? Math.max(0, Math.min(free, cap - inUse)) : free, inUse };
}

/** Seats, tokens this minute and breaker of every project (the closed ones too: calls may still be on them), for one model. */
export async function projectStatuses(model: string, now = Date.now()): Promise<ProjectStatus[]> {
  const { all: projects } = await loadProjects(now);
  const seats = await seatsInUse(projects.map((p) => projectPool(model, p.id)), now);
  return Promise.all(
    projects.map(async (p) => ({
      id: p.id,
      inUse: seats[projectPool(model, p.id)] ?? 0,
      inputLastMinute: await projectInputLastMinute(p.id, now),
      pausedForMs: (await breakerState(projectPool(model, p.id), now))?.retryAfterMs ?? 0,
    })),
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
  cache = null;
  memoryMeter.clear();
}
