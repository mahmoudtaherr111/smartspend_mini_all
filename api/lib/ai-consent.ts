/**
 * The person's yes to an AI company reading what they write, say, photograph and ask
 * (docs/decisions/0094-ai-reads-only-after-a-yes.md). Every path that sends their words to a model asks here first: the AI
 * builders of api/middleware.ts, the streamed chat, a live call, WhatsApp. Bank messages have their own consent, with
 * its own text (`capture/consent.ts`). Read from the database each time: a "no" holds from the next request on.
 */
import { TRPCError } from "@trpc/server";
import { and, eq, isNull } from "drizzle-orm";
import { AI_CONSENT_LIMIT_KIND, AI_CONSENT_TEXT_VERSION } from "../../contracts/ai-consent";
import { aiConsents, aiProviders, localUsers, users } from "../../db/schema";
import { getDb } from "../queries/connection";

export interface AiConsentOwner {
  id: number;
  type: string;
}

const REFUSAL = { message: "الأول وافق إن الذكاء الاصطناعي يقرا اللي بتبعته. من غير الموافقة تقدر تسجّل بإيدك." };
export const AI_CONSENT_NEEDED = REFUSAL.message;

const mine = (user: AiConsentOwner) => and(eq(aiConsents.userId, user.id), eq(aiConsents.userType, user.type), isNull(aiConsents.revokedAt));

/** When the person agreed to the text the app shows now; null when they never did, or took it back. */
export async function aiConsentGrantedAt(user: AiConsentOwner): Promise<Date | null> {
  const [row] = await getDb()
    .select({ grantedAt: aiConsents.grantedAt })
    .from(aiConsents)
    .where(and(mine(user), eq(aiConsents.textVersion, AI_CONSENT_TEXT_VERSION)))
    .limit(1);
  return row?.grantedAt ?? null;
}

export async function hasAiConsent(user: AiConsentOwner): Promise<boolean> {
  return (await aiConsentGrantedAt(user)) !== null;
}

/** Refuses with a kind the app answers by showing the question. */
export async function assertAiConsent(user: AiConsentOwner): Promise<void> {
  if (await hasAiConsent(user)) return;
  throw new TRPCError({ code: "FORBIDDEN", message: AI_CONSENT_NEEDED, cause: { limitKind: AI_CONSENT_LIMIT_KIND } });
}

/** Keeps a yes with the version read, or takes it back. The rows stay as the record of what was agreed and when. */
export async function setAiConsent(user: AiConsentOwner, granted: boolean): Promise<void> {
  await getDb().transaction(async (tx) => {
    const account = user.type === "local" ? localUsers : users;
    // Two taps at once, or an account being deleted, wait here: one row stays active, and none outlives its person.
    const [alive] = await tx.select({ id: account.id }).from(account).where(eq(account.id, user.id)).for("update");
    if (!alive) return;
    const [active] = await tx.select({ id: aiConsents.id, textVersion: aiConsents.textVersion }).from(aiConsents).where(mine(user)).limit(1);
    if (granted && active?.textVersion === AI_CONSENT_TEXT_VERSION) return;
    if (active) await tx.update(aiConsents).set({ revokedAt: new Date() }).where(mine(user));
    if (granted) await tx.insert(aiConsents).values({ userId: user.id, userType: user.type, textVersion: AI_CONSENT_TEXT_VERSION, grantedAt: new Date() });
  });
}

/** The AI companies the server is set up to send to, as the console names them; Google's models read on the server's own key. */
export async function aiCompanies(): Promise<string[]> {
  const rows = await getDb().select({ name: aiProviders.displayName }).from(aiProviders).where(eq(aiProviders.isActive, true));
  return [...new Set(["Google (Gemini)", ...rows.map((row) => row.name.trim()).filter((name) => name && !/gemini|google/i.test(name))])];
}
