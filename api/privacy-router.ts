/** The person's own say over the AI companies that read what they send (docs/decisions/0096-ai-reads-only-after-a-yes.md). */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { AI_CONSENT_TEXT_VERSION } from "../contracts/ai-consent";
import { aiCompanies, aiConsentGrantedAt, setAiConsent } from "./lib/ai-consent";
import { authedProcedure, router } from "./middleware";

export const privacyRouter = router({
  /** Whether the person agreed to the current text, when, and which companies read. */
  aiConsent: authedProcedure.query(async ({ ctx }) => {
    const [grantedAt, companies] = await Promise.all([aiConsentGrantedAt(ctx.user), aiCompanies()]);
    return { granted: grantedAt !== null, grantedAt, textVersion: AI_CONSENT_TEXT_VERSION, companies };
  }),

  /**
   * A yes names the version of the text and the companies that were on the screen: a version the server no longer uses is
   * not a yes to it, and a company that was not shown waits for another.
   */
  setAiConsent: authedProcedure
    .input(z.discriminatedUnion("granted", [
      z.object({ granted: z.literal(true), textVersion: z.string().max(20), companies: z.array(z.string().max(100)).max(50) }),
      z.object({ granted: z.literal(false) }),
    ]))
    .mutation(async ({ ctx, input }) => {
      if (input.granted && input.textVersion !== AI_CONSENT_TEXT_VERSION) {
        throw new TRPCError({ code: "PRECONDITION_FAILED", message: "نص الموافقة اتغيّر. حدّث التطبيق وجرّب تاني." });
      }
      await setAiConsent(ctx.user, input.granted, input.granted ? input.companies : undefined);
      return { granted: input.granted };
    }),
});
