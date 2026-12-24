/**
 * The person's own WhatsApp (decision 0078): whether it is linked to the account, a code to link it from WhatsApp,
 * unlinking, and the consents its messages need (Law 151 of 2020: reports, reminders and marketing, each with when
 * and where it was given).
 */
import { TRPCError } from "@trpc/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { localUsers, whatsappContacts } from "../db/schema";
import { authedProcedure, router } from "./middleware";
import { assertAiConsent } from "./lib/ai-consent";
import { getSystemSettings } from "./lib/settings-cache";
import { whatsAppConfig } from "./lib/whatsapp/client";
import { db } from "./queries/connection";
import { createLinkCode, unlinkWhatsApp } from "./services/agent/channels/whatsapp";

function ownerOf(user: { id: number; type: string }) {
  return { userId: user.id, userType: user.type === "local" ? ("local" as const) : ("oauth" as const) };
}

/** "201012345678" → "•••• 5678": the app shows which number is linked without holding it. */
function maskedNumber(digits: string | null): string | null {
  return digits ? `•••• ${digits.slice(-4)}` : null;
}

export const whatsappRouter = router({
  /** Linked or not, the consents, and whether the business number is set up at all. */
  status: authedProcedure.query(async ({ ctx }) => {
    const [contact] = await db
      .select()
      .from(whatsappContacts)
      .where(and(eq(whatsappContacts.userId, ctx.user.id), eq(whatsappContacts.userType, ctx.user.type)))
      .limit(1);
    const settings = await getSystemSettings();
    const linked = Boolean(contact?.linkedAt && (contact.bsuid || contact.waNumber));
    let reachableByPhone = false;
    if (ctx.user.type === "local") {
      const [localUser] = await db
        .select({ phoneVerifiedAt: localUsers.phoneVerifiedAt })
        .from(localUsers)
        .where(eq(localUsers.id, ctx.user.id))
        .limit(1);
      reachableByPhone = Boolean(localUser?.phoneVerifiedAt);
    }
    return {
      available: Boolean(whatsAppConfig()) && settings.whatsapp_agent_enabled !== "false" && Boolean(settings.whatsapp_business_number),
      linked,
      // A phone account is reached on its own number only once that number was proved.
      reachableByPhone,
      number: linked ? maskedNumber(contact?.waNumber ?? null) : null,
      linkedAt: contact?.linkedAt ?? null,
      consents: {
        reports: contact?.reportsConsent ?? false,
        reminders: contact?.remindersConsent ?? false,
        marketing: contact?.marketingConsent ?? false,
      },
    };
  }),

  /** A code to send from WhatsApp, with the link that opens WhatsApp with it typed in. */
  linkCode: authedProcedure.mutation(async ({ ctx }) => {
    const settings = await getSystemSettings();
    const business = (settings.whatsapp_business_number || "").replace(/\D/g, "");
    if (!whatsAppConfig() || settings.whatsapp_agent_enabled === "false" || !business) {
      throw new TRPCError({ code: "SERVICE_UNAVAILABLE", message: "الربط بالواتساب مش متاح دلوقتي." });
    }
    // What is sent on WhatsApp is read by the model too, so linking waits for the same yes.
    await assertAiConsent(ctx.user);
    const { code, expiresInSeconds } = await createLinkCode(ownerOf(ctx.user));
    const text = `اربط حسابي: ${code}`;
    return { code, expiresInSeconds, link: `https://wa.me/${business}?text=${encodeURIComponent(text)}` };
  }),

  unlink: authedProcedure.mutation(async ({ ctx }) => {
    await unlinkWhatsApp(ownerOf(ctx.user));
    return { ok: true };
  }),

  /** The consents the person gives or withdraws in the app's settings. */
  setConsents: authedProcedure
    .input(z.object({ reports: z.boolean().optional(), reminders: z.boolean().optional(), marketing: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const now = new Date();
      const set = {
        ...(input.reports !== undefined ? { reportsConsent: input.reports } : {}),
        ...(input.reminders !== undefined ? { remindersConsent: input.reminders } : {}),
        ...(input.marketing !== undefined
          ? { marketingConsent: input.marketing, marketingConsentAt: now, marketingConsentSource: "settings" }
          : {}),
        ...(input.reports || input.reminders || input.marketing ? { optedOutAt: null } : {}),
        updatedAt: now,
      };
      await db
        .insert(whatsappContacts)
        .values({ userId: ctx.user.id, userType: ctx.user.type, ...set })
        .onDuplicateKeyUpdate({ set });
      return { ok: true };
    }),
});
