/**
 * The person's yes to an AI company reading what they write, say, photograph and ask
 * (docs/decisions/0094-ai-reads-only-after-a-yes.md). Every path that sends their words to a model asks here first: the AI
 * builders of api/middleware.ts, the streamed chat, a live call, WhatsApp, and the jobs that work on their words later
 * (memory vectors, monthly digests, call summaries). Bank messages have their own consent, with its own text
 * (`capture/consent.ts`). Read from the database each time: a "no" holds from the next request on. A yes covers the
 * companies it named: one the server starts sending to later waits for a new yes.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, isNull, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { AI_CONSENT_LIMIT_KIND, AI_CONSENT_TEXT_VERSION } from "../../contracts/ai-consent";
import { aiConsents, aiProviders, localUsers, users } from "../../db/schema";
import { getDb } from "../queries/connection";
import { env } from "./env";
import { getSystemSettings } from "./settings-cache";

export interface AiConsentOwner {
  id: number;
  type: string;
}

const REFUSAL = { message: "الأول وافق إن الذكاء الاصطناعي يقرا اللي بتبعته. من غير الموافقة تقدر تسجّل بإيدك." };
export const AI_CONSENT_NEEDED = REFUSAL.message;

const mine = (user: AiConsentOwner) => and(eq(aiConsents.userId, user.id), eq(aiConsents.userType, user.type), isNull(aiConsents.revokedAt));

/** A yes to the text the app shows now, which named every one of `companies`. */
const covers = (companies: string[]) =>
  and(eq(aiConsents.textVersion, AI_CONSENT_TEXT_VERSION), sql`JSON_CONTAINS(${aiConsents.companies}, ${JSON.stringify(companies)})`);

/** When the person agreed to what the app shows now; null when they never did, or took it back. */
export async function aiConsentGrantedAt(user: AiConsentOwner): Promise<Date | null> {
  const [row] = await getDb()
    .select({ grantedAt: aiConsents.grantedAt })
    .from(aiConsents)
    .where(and(mine(user), covers(await aiCompanies())))
    .limit(1);
  return row?.grantedAt ?? null;
}

export async function hasAiConsent(user: AiConsentOwner): Promise<boolean> {
  return (await aiConsentGrantedAt(user)) !== null;
}

/** For a job that goes over many people's rows: the condition that the owner's yes holds now. */
export async function ownerAgreed(userId: AnyColumn, userType: AnyColumn): Promise<SQL> {
  const companies = await aiCompanies();
  return sql`EXISTS (SELECT 1 FROM ${aiConsents} WHERE ${and(eq(aiConsents.userId, userId), eq(aiConsents.userType, userType), isNull(aiConsents.revokedAt), covers(companies))})`;
}

/** Refuses with a kind the app answers by showing the question. */
export async function assertAiConsent(user: AiConsentOwner): Promise<void> {
  if (await hasAiConsent(user)) return;
  throw new TRPCError({ code: "FORBIDDEN", message: AI_CONSENT_NEEDED, cause: { limitKind: AI_CONSENT_LIMIT_KIND } });
}

/**
 * Keeps a yes with the version and the companies that were on the screen, or takes it back. The rows stay as the record
 * of what was agreed and when.
 */
export async function setAiConsent(user: AiConsentOwner, granted: boolean, shown?: string[]): Promise<void> {
  const companies = granted ? [...new Set(shown ?? (await aiCompanies()))].sort() : [];
  await getDb().transaction(async (tx) => {
    const account = user.type === "local" ? localUsers : users;
    // Two taps at once, or an account being deleted, wait here: one row stays active, and none outlives its person.
    const [alive] = await tx.select({ id: account.id }).from(account).where(eq(account.id, user.id)).for("update");
    if (!alive) return;
    const [active] = await tx.select({ textVersion: aiConsents.textVersion, companies: aiConsents.companies }).from(aiConsents).where(mine(user)).limit(1);
    if (granted && active?.textVersion === AI_CONSENT_TEXT_VERSION && companies.every((name) => active.companies?.includes(name))) return;
    if (active) await tx.update(aiConsents).set({ revokedAt: new Date() }).where(mine(user));
    if (granted) {
      await tx.insert(aiConsents).values({ userId: user.id, userType: user.type, textVersion: AI_CONSENT_TEXT_VERSION, companies, grantedAt: new Date() });
    }
  });
}

const GOOGLE = "Google (Gemini)";

/**
 * The AI companies the server is set up to send to: the console's active providers by the names it gives them, and the
 * built-in ones that have a key (`builtinRouting`). Google's models read on the server's own key.
 */
export async function aiCompanies(): Promise<string[]> {
  const [rows, settings] = await Promise.all([
    getDb()
      .select({ slug: aiProviders.slug, name: aiProviders.displayName, baseUrl: aiProviders.baseUrl })
      .from(aiProviders)
      .where(eq(aiProviders.isActive, true)),
    getSystemSettings(),
  ]);
  const configured = new Set(rows.map((row) => row.slug));
  const builtin = [
    { slug: "groq", name: "Groq", key: settings.groq_api_key || env.GROQ_API_KEY },
    { slug: "fireworks", name: "Fireworks AI", key: settings.fireworks_api_key || env.FIREWORKS_API_KEY },
    { slug: "nvidia", name: "NVIDIA", key: settings.nvidia_api_key || env.NVIDIA_API_KEY },
  ].filter((provider) => provider.key && !configured.has(provider.slug));
  return [
    ...new Set([
      GOOGLE,
      ...rows.map((row) => (/\.googleapis\.com/i.test(row.baseUrl) ? GOOGLE : row.name.trim())).filter(Boolean),
      ...builtin.map((provider) => provider.name),
    ]),
  ];
}
