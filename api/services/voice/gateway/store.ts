/**
 * Where a call's short-lived state lives: Redis, so a dropped call can be picked up by any server, with the
 * process-memory fallback only where the cache runtime allows it (development). Tickets are single-use and
 * stored by hash; nothing here is written to MySQL.
 */
import { createHash } from "crypto";
import {
  cacheDel,
  cacheGet,
  cacheSet,
  getCacheRuntimeStatus,
  getRedisClient,
} from "../../../lib/redis-client";

export const TICKET_TTL_SECONDS = 60;
export const CALL_STATE_TTL_SECONDS = 3 * 60 * 60;
/** How long the words of a call wait for the post-call summary before they are gone for good. */
export const TRANSCRIPT_TTL_SECONDS = 60 * 60;

export const hashSecret = (value: string): string =>
  createHash("sha256").update(value).digest("hex");

const ticketKey = (ticket: string) => `voice:ticket:${hashSecret(ticket)}`;
// Both keys of a call share one hash tag, so the check-and-set also runs on a Redis Cluster.
const callKey = (callId: string) => `voice:call:{${callId}}`;
/** The ownership fields alone, so the check-and-set never decodes the whole state (it can hold 24,000 characters). */
const callMetaKey = (callId: string) => `voice:call:meta:{${callId}}`;
const transcriptKey = (callId: string) => `voice:transcript:${callId}`;

/** True when there is somewhere to keep call state: Redis, or the memory fallback where it is allowed. */
export async function callStateAvailable(): Promise<boolean> {
  return (
    Boolean(await getRedisClient()) ||
    getCacheRuntimeStatus().memoryFallbackAllowed
  );
}

/** Stores a ticket; throws when it could not be stored, so the caller rolls the call back instead of handing out a dud. */
export async function putTicket<T>(ticket: string, payload: T): Promise<void> {
  const raw = JSON.stringify(payload);
  const client = await getRedisClient();
  if (client) {
    const reply = await client.set(ticketKey(ticket), raw, { EX: TICKET_TTL_SECONDS });
    if (reply !== "OK") throw new Error("voice_ticket_not_stored");
    return;
  }
  if (!getCacheRuntimeStatus().memoryFallbackAllowed) throw new Error("voice_ticket_not_stored");
  await cacheSet(ticketKey(ticket), TICKET_TTL_SECONDS, raw);
}

/** Returns the ticket's payload once; a second take of the same ticket gets null. */
export async function takeTicket<T>(ticket: string): Promise<T | null> {
  const key = ticketKey(ticket);
  const client = await getRedisClient();
  let raw: string | null = null;
  if (client) {
    try {
      const [value] = await client.multi().get(key).del(key).exec();
      raw = typeof value === "string" ? value : null;
    } catch {
      raw = null;
    }
    // The memory copy cacheSet may have kept must not answer a second take.
    await cacheDel(key);
  } else {
    raw = await cacheGet(key);
    await cacheDel(key);
  }
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

// KEYS[1] the state, KEYS[2] its ownership fields; ARGV[1] the state, ARGV[2] the lifetime, ARGV[3] the new fields.
// Only the small fields are decoded; a state saved before they existed falls back to decoding the state once.
const SAVE_CALL_LUA = `
local meta = redis.call('GET', KEYS[2])
if not meta then meta = redis.call('GET', KEYS[1]) end
local candidate = cjson.decode(ARGV[3])
if meta then
  local previous = cjson.decode(meta)
  if previous.closed then return 0 end
  local previousEpoch = tonumber(previous.epoch or 0)
  local nextEpoch = tonumber(candidate.epoch or 0)
  if previousEpoch > nextEpoch or (previousEpoch == nextEpoch and previous.owner ~= candidate.owner) then return 0 end
  if previousEpoch == nextEpoch and tonumber(previous.revision or 0) > tonumber(candidate.revision or 0) then return 1 end
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
redis.call('SET', KEYS[2], ARGV[3], 'EX', ARGV[2])
return 1
`;

/**
 * `saved`; `superseded` when another server owns the call now or it ended (this server must let go); `unavailable` when
 * the store cannot be reached (Redis down or reconnecting): the call keeps going and tries again, it is not lost.
 */
export type SaveCallResult = "saved" | "superseded" | "unavailable";

/** An older server cannot overwrite a takeover or recreate an ended call. */
export async function saveCallState<T>(
  callId: string,
  state: T,
): Promise<SaveCallResult> {
  const raw = JSON.stringify(state);
  const fields = state as { epoch?: number; owner?: string; revision?: number };
  const meta = JSON.stringify({ epoch: fields.epoch ?? 0, owner: fields.owner ?? "", revision: fields.revision ?? 0 });
  const client = await getRedisClient();
  if (client) {
    try {
      const reply = Number(
        await client.eval(SAVE_CALL_LUA, {
          keys: [callKey(callId), callMetaKey(callId)],
          arguments: [raw, String(CALL_STATE_TTL_SECONDS), meta],
        }),
      );
      return reply === 1 ? "saved" : "superseded";
    } catch {
      return "unavailable";
    }
  }
  if (!getCacheRuntimeStatus().memoryFallbackAllowed) return "unavailable";
  const previous = await cacheGet(callKey(callId));
  const next = state as { epoch?: number; owner?: string; revision?: number };
  if (previous) {
    const prior = JSON.parse(previous) as {
      epoch?: number;
      owner?: string;
      revision?: number;
      closed?: boolean;
    };
    if (
      prior.closed ||
      (prior.epoch ?? 0) > (next.epoch ?? 0) ||
      ((prior.epoch ?? 0) === (next.epoch ?? 0) && prior.owner !== next.owner)
    )
      return "superseded";
    if (
      (prior.epoch ?? 0) === (next.epoch ?? 0) &&
      (prior.revision ?? 0) > (next.revision ?? 0)
    )
      return "saved";
  }
  await cacheSet(callKey(callId), CALL_STATE_TTL_SECONDS, raw);
  return "saved";
}

/**
 * What the store knows about a call, told apart: its state, `closed` (a tombstone: it ended), `missing` (never stored
 * or expired) or `unavailable` (the store could not be read). Only `closed` means another server ended it.
 */
export type CallStateRead<T> =
  | { kind: "state"; state: T }
  | { kind: "closed" }
  | { kind: "missing" }
  | { kind: "unavailable" };

export async function readCallState<T>(callId: string): Promise<CallStateRead<T>> {
  const client = await getRedisClient();
  let raw: string | null;
  if (client) {
    try {
      raw = await client.get(callKey(callId));
    } catch {
      return { kind: "unavailable" };
    }
  } else if (getCacheRuntimeStatus().memoryFallbackAllowed) {
    raw = await cacheGet(callKey(callId));
  } else {
    return { kind: "unavailable" };
  }
  if (!raw) return { kind: "missing" };
  try {
    const parsed = JSON.parse(raw);
    return parsed?.closed ? { kind: "closed" } : { kind: "state", state: parsed as T };
  } catch {
    return { kind: "missing" };
  }
}

export async function loadCallState<T>(callId: string): Promise<T | null> {
  const raw = await cacheGet(callKey(callId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed?.closed ? null : (parsed as T);
  } catch {
    return null;
  }
}

export async function deleteCallState(callId: string): Promise<void> {
  // A tombstone holds no user data, token or transcript; delayed checkpoints cannot resurrect the call.
  const tombstone = JSON.stringify({ closed: true });
  await cacheSet(callKey(callId), CALL_STATE_TTL_SECONDS, tombstone);
  await cacheSet(callMetaKey(callId), CALL_STATE_TTL_SECONDS, tombstone);
}

export interface TranscriptLine {
  /**
   * `forgotten`: something the user asked to forget during the call (or from the memory screen while its summary was
   * pending). It travels with the words, lives as long as they do, and tells the summary what to leave out.
   */
  role: "user" | "assistant" | "forgotten";
  text: string;
}

/** Kept only until the post-call summary reads it; never in MySQL (the user's decision: no stored transcripts). */
export async function saveTranscript(
  callId: string,
  lines: TranscriptLine[],
): Promise<void> {
  await cacheSet(
    transcriptKey(callId),
    TRANSCRIPT_TTL_SECONDS,
    JSON.stringify(lines),
  );
}

/** Read without deleting, so a summary that fails can be tried again while the words are still here. */
export async function readTranscript(
  callId: string,
): Promise<TranscriptLine[] | null> {
  const raw = await cacheGet(transcriptKey(callId));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as TranscriptLine[]) : null;
  } catch {
    return null;
  }
}

export async function deleteTranscript(callId: string): Promise<void> {
  await cacheDel(transcriptKey(callId));
}

/** Adds a forgotten item to words still waiting for their summary; nothing when they are gone. */
export async function appendForgotten(
  callId: string,
  text: string,
): Promise<boolean> {
  const lines = await readTranscript(callId);
  if (!lines) return false;
  lines.push({ role: "forgotten", text });
  await saveTranscript(callId, lines);
  return true;
}
