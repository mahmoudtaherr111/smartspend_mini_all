/**
 * The user's assistant (decision 0085): Loji or Hazem, the same one in the call, the chat and WhatsApp. `get` says
 * which ones the admin has on and which the user chose (null until they choose, when the app asks once); `set` saves
 * the choice. See api/services/personas/.
 */
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { PERSONA_IDS, PERSONAS } from "../contracts/personas";
import { authedProcedure, router } from "./middleware";
import { currentPersona, personaSettings, savePersona } from "./services/personas/choice";

export const assistantRouter = router({
  get: authedProcedure.query(async ({ ctx }) => {
    const { persona, settings, saved } = await currentPersona(ctx.user.id, ctx.user.type);
    return {
      personas: settings.enabled.map((id) => PERSONAS[id]),
      /** The user's own choice; null means the app should ask. */
      chosen: saved && settings.enabled.includes(saved) ? saved : null,
      /** Who answers now (the choice, else the first the admin has on). */
      current: persona,
    };
  }),

  set: authedProcedure.input(z.object({ persona: z.enum(PERSONA_IDS) })).mutation(async ({ ctx, input }) => {
    const settings = await personaSettings();
    if (!settings.enabled.includes(input.persona)) {
      const who = PERSONAS[input.persona];
      throw new TRPCError({ code: "BAD_REQUEST", message: `${who.nameAr} مش ${who.gender === "female" ? "متاحة" : "متاح"} دلوقتي.` });
    }
    await savePersona(ctx.user.id, ctx.user.type, input.persona);
    return { chosen: input.persona };
  }),
});
