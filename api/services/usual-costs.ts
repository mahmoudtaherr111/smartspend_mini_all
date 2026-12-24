/**
 * What a recording, a minute of a call and a message to the assistant usually cost, measured from everybody's own use.
 * The plans page and the usage card turn limits kept in tokens and money into recordings, minutes and messages with
 * these. Each is asked of the database once an hour in a process, behind the requests that want it: nobody waits for it.
 * Until there is an answer, or enough to measure, a known figure stands in.
 */
import { and, eq, gt, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { aiTokenLedgers, chatMessages, recordingRequests, voiceCalls } from "../../db/schema";
import { createLogger } from "../lib/log";
import { getDb } from "../queries/connection";

const log = createLogger("usual-costs");
const HOUR = 3_600_000;
/** A measurement that failed is asked again after this long, not by the next request. */
const RETRY = 5 * 60_000;

/** An everyday recording with the reader's instructions served from the provider's cache. */
const RECORDING_TOKENS = 1_600;
/** The dear end of what a spoken minute was measured at (docs/decisions/0076-voice-v4-egyptian-advisor.md). */
const CALL_MINUTE_USD = 0.074;
/** One message with its tools: what the console tells the admin, and its cost with most of it cached. */
const CHAT_MESSAGE = { tokens: 15_000, egp: 0.2 };

/** Every AI ledger channel billed to the chat/WhatsApp assistant (including its analyst and market tool calls). */
export const AGENT_SPEND_CHANNELS: readonly string[] = [
  "chat",
  "whatsapp",
  "chat_analyst",
  "whatsapp_analyst",
  "chat_market",
  "whatsapp_market",
  "chat_market_search",
  "whatsapp_market_search",
  "chat_memory",
  "whatsapp_memory",
];

/** Answers at once with the last measurement, or the known figure, and measures again behind it when an hour has passed. */
export function hourly<T>(name: string, known: T, measure: (now: Date) => Promise<T | null>): (now?: Date) => T {
  let value = known;
  let asked = { at: Number.NEGATIVE_INFINITY, holds: HOUR };
  return (now = new Date()) => {
    if (Math.abs(now.getTime() - asked.at) >= asked.holds) {
      const mine = (asked = { at: now.getTime(), holds: HOUR });
      void measure(now).then(
        (measured) => {
          value = measured ?? known;
        },
        (error: unknown) => {
          mine.holds = RETRY;
          log.warn({ err: error, event: "usual_costs.unread", what: name }, "A usual cost could not be measured");
        },
      );
    }
    return value;
  };
}

/**
 * What a finished recording really cost, across every user since `since`: the tokens charged per completed request,
 * the speech of a voice note included. The console turns a plan's monthly tokens into a number of recordings with it.
 */
export async function averageRecordingTokens(since: Date): Promise<{ tokens: number; requests: number }> {
  const [row] = await getDb().select({
    tokens: sql<number>`COALESCE(AVG(${recordingRequests.chargedTokens}), 0)`,
    requests: sql<number>`COUNT(*)`,
  }).from(recordingRequests).where(and(
    eq(recordingRequests.status, "done"),
    gt(recordingRequests.chargedTokens, 0),
    gte(recordingRequests.createdAt, since),
  ));
  return { tokens: Math.round(Number(row?.tokens ?? 0)), requests: Number(row?.requests ?? 0) };
}

/** What everyone's recordings of the last day cost on average, in tokens. */
export const everyoneRecordingTokens = hourly("recording", RECORDING_TOKENS, async (now) =>
  (await averageRecordingTokens(new Date(now.getTime() - 24 * HOUR))).tokens || null);

/** What a minute of a paid call cost in the last 30 days, once there are 30 minutes of them. */
export const callMinuteUsd = hourly("call_minute", CALL_MINUTE_USD, async (now) => {
  const [row] = await getDb()
    .select({ usd: sql<string>`COALESCE(SUM(${voiceCalls.costUsd}), 0)`, seconds: sql<string>`COALESCE(SUM(${voiceCalls.billedSeconds}), 0)` })
    .from(voiceCalls)
    .where(and(gte(voiceCalls.startedAt, new Date(now.getTime() - 30 * 24 * HOUR)), gt(voiceCalls.costUsd, "0"), gt(voiceCalls.billedSeconds, 0)));
  const minutes = Number(row?.seconds ?? 0) / 60;
  return minutes >= 30 ? Number(row.usd) / minutes : null;
});

/** What one message to the assistant took in the last day, everything it asked included, once there are 100 of them. */
export const chatMessageCost = hourly("chat_message", CHAT_MESSAGE, async (now) => {
  const since = new Date(now.getTime() - 24 * HOUR);
  const spent = and(inArray(aiTokenLedgers.channel, [...AGENT_SPEND_CHANNELS]), gte(aiTokenLedgers.createdAt, since), isNotNull(aiTokenLedgers.conversationId));
  const [ledger] = await getDb()
    .select({ tokens: sql<string>`COALESCE(SUM(${aiTokenLedgers.totalTokens}), 0)`, egp: sql<string>`COALESCE(SUM(${aiTokenLedgers.costEgp}), 0)` })
    .from(aiTokenLedgers)
    .where(spent);
  const talks = getDb().selectDistinct({ id: aiTokenLedgers.conversationId }).from(aiTokenLedgers).where(spent).as("talks");
  const [sent] = await getDb()
    .select({ count: sql<string>`COUNT(*)` })
    .from(talks)
    .innerJoin(chatMessages, eq(chatMessages.conversationId, talks.id))
    .where(and(eq(chatMessages.role, "user"), gte(chatMessages.createdAt, since)));
  const messages = Number(sent?.count ?? 0);
  return messages >= 100 && Number(ledger.tokens) > 0 ? { tokens: Number(ledger.tokens) / messages, egp: Number(ledger.egp) / messages } : null;
});
