/**
 * What the last hour's sends to phones came to: how many Firebase, the browsers' push services and Meta took, and how
 * many they refused, by code. Counted in ten-minute slices in Redis, so every replica adds to the same numbers; in
 * this process when there is no Redis. The server status and its alerts read it.
 */
import { createLogger } from "./log";
import { getRedisClient } from "./redis-client";

const log = createLogger("send-health");

export type SendChannel = "push" | "whatsapp";

const SLICE_MS = 10 * 60_000;
const SLICES = 6;
const TAKEN = "ok";

const memory = new Map<string, Map<string, number>>();
const keyOf = (channel: SendChannel, slice: number) => `health:${channel}:${slice}`;

/** Refusals that are about one person, not about our account: they say nothing about whether sending works. */
const ABOUT_THE_PERSON = new Set(["131026", "131047", "131049", "131050", "130472"]);

/** Codes that stop every send until the owner acts: a credential, the payment method, the account or a template. */
const URGENT: Record<SendChannel, Set<string>> = {
  whatsapp: new Set(["10", "190", "200", "368", "131005", "131031", "131042", "131045", "132001", "132015", "132016", "133010", "http_401"]),
  // `app/invalid-credential` is Firebase's own word for a service-account key it can no longer get a token with.
  push: new Set(["app/invalid-credential", "messaging/third-party-auth-error", "messaging/authentication-error", "messaging/mismatched-credential", "webpush/401", "webpush/403"]),
};

/** The fewest refusals, and their least share of the hour's sends, that are worth an alert. */
const ALERT_MIN_REFUSED = 5;
const ALERT_SHARE = 0.25;

/** Adds one delivery to the current slice. Never throws: counting never fails a send. */
export async function recordSends(channel: SendChannel, taken: number, refused: Record<string, number> = {}, now = Date.now()): Promise<void> {
  const counts = Object.entries({ ...refused, ...(taken ? { [TAKEN]: taken } : {}) }).filter(([code, n]) => n > 0 && !ABOUT_THE_PERSON.has(code));
  if (!counts.length) return;
  const key = keyOf(channel, Math.floor(now / SLICE_MS));
  try {
    const client = await getRedisClient();
    if (client) {
      const batch = client.multi();
      for (const [code, n] of counts) batch.hIncrBy(key, code, n);
      batch.expire(key, (SLICES + 1) * (SLICE_MS / 1000));
      await batch.exec();
      return;
    }
  } catch (err) {
    log.warn({ err, event: "send_health.write_failed", channel }, "A delivery could not be counted");
  }
  const slice = memory.get(key) ?? new Map<string, number>();
  for (const [code, n] of counts) slice.set(code, (slice.get(code) ?? 0) + n);
  memory.set(key, slice);
  if (memory.size > 4 * SLICES) memory.delete(memory.keys().next().value!);
}

export interface SendHealth {
  taken: number;
  refused: number;
  /** The commonest refusal, or the urgent one when there is one. */
  code: string | null;
  urgent: boolean;
  /** Whether the hour's refusals are worth waking somebody for. */
  failing: boolean;
}

export async function sendHealth(channel: SendChannel, now = Date.now()): Promise<SendHealth> {
  const current = Math.floor(now / SLICE_MS);
  const totals = new Map<string, number>();
  for (let slice = current - SLICES + 1; slice <= current; slice += 1) {
    const key = keyOf(channel, slice);
    for (const [code, n] of memory.get(key) ?? []) totals.set(code, (totals.get(code) ?? 0) + n);
    try {
      const client = await getRedisClient();
      if (client) for (const [code, n] of Object.entries(await client.hGetAll(key))) totals.set(code, (totals.get(code) ?? 0) + Number(n));
    } catch (err) {
      log.warn({ err, event: "send_health.read_failed", channel }, "Delivery counts could not be read");
    }
  }
  const taken = totals.get(TAKEN) ?? 0;
  totals.delete(TAKEN);
  const codes = [...totals].sort((a, b) => b[1] - a[1]);
  const refused = codes.reduce((sum, [, n]) => sum + n, 0);
  const urgentCode = codes.find(([code]) => URGENT[channel].has(code))?.[0];
  const urgent = urgentCode !== undefined;
  return {
    taken,
    refused,
    code: urgentCode ?? codes[0]?.[0] ?? null,
    urgent,
    failing: urgent || (refused >= ALERT_MIN_REFUSED && refused >= (taken + refused) * ALERT_SHARE),
  };
}
