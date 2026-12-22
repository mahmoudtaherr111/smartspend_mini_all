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
import { GEMINI_LIVE_URL } from "../engine/gemini-live";
import type { EngineUsage } from "../engine/types";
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
  maxCalls: number;
  inputTpm: number;
  priority: number;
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

let cache: { at: number; projects: VoiceProject[] } | null = null;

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
    maxCalls: limits.unavailable ? 0 : limits.poolMax,
    inputTpm: Number.isFinite(tpm) && tpm > 0 ? tpm : 0,
    priority: 0,
  };
}

/** The active projects with a readable key, or the `default` project when there are none. */
export async function loadVoiceProjects(now = Date.now()): Promise<VoiceProject[]> {
  if (cache && now - cache.at < PROJECTS_TTL_MS) return cache.projects;
  const settings = await getSystemSettings();
  let projects: VoiceProject[] = [];
  try {
    const rows = await db
      .select()
      .from(voiceProjects)
      .where(eq(voiceProjects.isActive, true))
      .orderBy(asc(voiceProjects.priority), asc(voiceProjects.id));
    for (const row of rows) {
      const opened = openProviderKey(row.apiKeyEncrypted);
      if (!opened.key) {
        log.warn({ event: "voice.project_key_unreadable", projectId: row.id }, "A voice project's key does not open");
        continue;
      }
      projects.push({
        id: `p${row.id}`,
        label: row.label,
        keys: [opened.key],
        tier: row.tier === "paid" ? "paid" : "free",
        maxCalls: Math.max(0, row.maxCalls),
        inputTpm: Math.max(0, row.inputTpm),
        priority: row.priority,
      });
    }
  } catch (err) {
    log.warn({ event: "voice.projects_load_failed", err }, "Voice projects not loaded; the default project is used");
    projects = [];
  }
  if (projects.length === 0) projects = [defaultProject(settings)];
  cache = { at: now, projects };
  return projects;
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
  const projects = await loadVoiceProjects();
  const id = await projectOfCall(callId);
  return (projects.find((p) => p.id === id) ?? projects[0]).keys;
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

/**
 * Takes (or renews) the call's seat. A call already on a project renews its seat there (`live` calls pass a tripped
 * breaker, as before); a new call goes to the best project with room. The admin's `voice_max_concurrent_calls` still
 * caps every project together.
 */
export async function admitToProject(seat: CallSeat, options: { live?: boolean } = {}, now = Date.now()): Promise<ProjectAdmission> {
  const settings = await getSystemSettings();
  const projects = await loadVoiceProjects(now);
  const userMax = admissionLimits(settings).userMax;
  const request = (project: VoiceProject) => ({ pool: projectPool(seat.model, project.id), callId: seat.callId, user: seat.user });

  const keptId = await projectOfCall(seat.callId);
  const kept = projects.find((p) => p.id === keptId);
  if (kept) {
    const result = await admitCall(request(kept), { poolMax: kept.maxCalls, userMax }, now, options);
    if (result.ok) return { ok: true, project: kept, inUse: result.inUse };
    if (options.live || result.reason === "user_busy") return result;
    // A call not yet live whose project filled up or paused may take another one.
  }

  const pools = projects.map((p) => projectPool(seat.model, p.id));
  const seats = await seatsInUse(pools, now);
  const total = Object.values(seats).reduce((a, b) => a + b, 0);
  const globalCap = Number.parseInt(String(settings.voice_max_concurrent_calls ?? "0"), 10) || 0;
  // The single default project keeps its own cap through admissionLimits; the global cap is for several projects.
  if (projects.length > 1 && globalCap > 0 && total >= globalCap) return { ok: false, reason: "pool_full", inUse: total };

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
  if (projects.length === 1 && projects[0].maxCalls === 0) return { ok: false, reason: "unavailable", inUse: 0 };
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
  if (open.length === 0) return { ok: false, reason: "provider_quota", inUse: total, retryAfterMs };
  return { ok: false, reason: "pool_full", inUse: total };
}

/** Gives the call's seat back; `keepUser` when the call goes on (it moves to another model's pool). */
export async function releaseProjectSeat(seat: CallSeat, options: { keepUser?: boolean } = {}): Promise<void> {
  const id = await projectOfCall(seat.callId);
  const projects = await loadVoiceProjects();
  const ids = id ? [id] : projects.map((p) => p.id);
  for (const projectId of ids) {
    await releaseCall({ pool: projectPool(seat.model, projectId), callId: seat.callId, user: seat.user }, options);
  }
  if (!options.keepUser) await stateDel(stickyKey(seat.callId)).catch(() => undefined);
}

/**
 * The call's project refused a session for quota: new calls stop going there for a while, and this call leaves it,
 * so its next connection is admitted to another project (a new session that continues the call).
 */
export async function projectQuotaRefused(seat: CallSeat): Promise<void> {
  const id = (await projectOfCall(seat.callId)) ?? "default";
  await tripBreaker(projectPool(seat.model, id));
  if (id !== "default") {
    await releaseCall({ pool: projectPool(seat.model, id), callId: seat.callId, user: seat.user }, { keepUser: true });
    await stateDel(stickyKey(seat.callId)).catch(() => undefined);
  }
}

// ─── For the admin console ───────────────────────────────────────────

export interface ProjectStatus {
  id: string;
  inUse: number;
  inputLastMinute: number;
  pausedForMs: number;
}

/** Seats, tokens this minute and breaker of every active project, for one model. */
export async function projectStatuses(model: string, now = Date.now()): Promise<ProjectStatus[]> {
  const projects = await loadVoiceProjects(now);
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
      finish(false, response.statusCode === 429 ? "provider_quota" : `http_${response.statusCode ?? 0}`);
    });
    ws.on("close", (code, reason) => finish(false, /quota/i.test(String(reason)) ? "provider_quota" : `closed_${code}`));
    ws.on("error", () => finish(false, "transport_error"));
  });
}


/** For tests: forget the cached projects and this process's meter. */
export function resetProjectMemory(): void {
  cache = null;
  memoryMeter.clear();
}
