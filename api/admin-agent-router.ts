/**
 * What the assistant costs and does, for the console (decisions 0077–0079): its model calls per channel from the AI
 * ledger (cost, cached share), the WhatsApp messages sent per purpose with what Meta billed, the messages people sent
 * by kind and outcome, and how many accounts linked WhatsApp or agreed to reports. Counts and money only, never what
 * was said.
 */
import { and, count, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { aiTokenLedgers, whatsappContacts, whatsappInbound, whatsappMessages } from "../db/schema";
import { adminProcedure, router } from "./middleware";
import { getSystemSettings } from "./lib/settings-cache";
import { db } from "./queries/connection";

/** What one WhatsApp message costs by Meta's category, in US dollars: the console's rates, else Egypt's rate card. */
export function whatsappRateUsd(settings: Record<string, string>, category: string | null): number {
  const key = (category || "service").toLowerCase();
  const defaults: Record<string, number> = { marketing: 0.0644, utility: 0.0036, authentication: 0.0036, service: 0.0036 };
  const set = Number(settings[`whatsapp_rate_usd_${key}`]);
  return Number.isFinite(set) && set >= 0 && settings[`whatsapp_rate_usd_${key}`] !== undefined && settings[`whatsapp_rate_usd_${key}`] !== ""
    ? set
    : (defaults[key] ?? defaults.service);
}

export const adminAgentRouter = router({
  stats: adminProcedure.input(z.object({ days: z.number().int().min(1).max(90).default(30) })).query(async ({ input }) => {
    const since = new Date(Date.now() - input.days * 86_400_000);
    const settings = await getSystemSettings();
    const rate = Number(settings.usd_to_egp_rate) || 48.5;

    const models = await db
      .select({
        channel: aiTokenLedgers.channel,
        steps: count(),
        people: sql<number>`COUNT(DISTINCT CONCAT(${aiTokenLedgers.userType}, ':', ${aiTokenLedgers.userId}))`,
        egp: sql<string>`COALESCE(SUM(${aiTokenLedgers.costEgp}), 0)`,
        prompt: sql<string>`COALESCE(SUM(${aiTokenLedgers.promptTokens}), 0)`,
        cached: sql<string>`COALESCE(SUM(${aiTokenLedgers.cachedTokens}), 0)`,
      })
      .from(aiTokenLedgers)
      .where(and(inArray(aiTokenLedgers.channel, ["chat", "whatsapp"]), gte(aiTokenLedgers.createdAt, since)))
      .groupBy(aiTokenLedgers.channel);

    const sent = await db
      .select({
        purpose: whatsappMessages.purpose,
        category: whatsappMessages.pricingCategory,
        billable: whatsappMessages.billable,
        messages: count(),
      })
      .from(whatsappMessages)
      .where(gte(whatsappMessages.createdAt, since))
      .groupBy(whatsappMessages.purpose, whatsappMessages.pricingCategory, whatsappMessages.billable);

    const received = await db
      .select({ kind: whatsappInbound.kind, status: whatsappInbound.status, messages: count() })
      .from(whatsappInbound)
      .where(gte(whatsappInbound.receivedAt, since))
      .groupBy(whatsappInbound.kind, whatsappInbound.status);

    const [linked] = await db.select({ accounts: count() }).from(whatsappContacts).where(isNotNull(whatsappContacts.linkedAt));
    const [reports] = await db.select({ accounts: count() }).from(whatsappContacts).where(eq(whatsappContacts.reportsConsent, true));

    return {
      days: input.days,
      models: models.map((row) => {
        const egp = Number(row.egp);
        const prompt = Number(row.prompt);
        return {
          channel: row.channel,
          steps: Number(row.steps),
          people: Number(row.people),
          egp,
          egpPerPerson: Number(row.people) ? egp / Number(row.people) : 0,
          cachedShare: prompt ? Number(row.cached) / prompt : 0,
        };
      }),
      whatsappSent: sent.map((row) => {
        const billed = row.billable === true ? Number(row.messages) : 0;
        return {
          purpose: row.purpose,
          category: row.category,
          billable: row.billable,
          messages: Number(row.messages),
          // Only messages Meta said it billed are priced; an unknown one (no status yet) is not counted.
          egp: billed * whatsappRateUsd(settings, row.category) * rate,
        };
      }),
      whatsappReceived: received.map((row) => ({ kind: row.kind, status: row.status, messages: Number(row.messages) })),
      linkedAccounts: Number(linked?.accounts ?? 0),
      reportsConsent: Number(reports?.accounts ?? 0),
    };
  }),
});
