import { businessDateKey } from "./lib/app-time";
import { env } from "./lib/env";
import { aiSwitchesOff } from "./lib/feature-switches";
import { ledgerVersion } from "./lib/ledger-version";
import { getSystemSettings } from "./lib/settings-cache";
import { publicProcedure, router } from "./middleware";

export const appConfigRouter = router({
  // What a client needs before anyone signs in: the oldest build the server still works with, where to update, and
  // what an admin stopped. It is public: it holds nothing about a person, only, for the one signed in, the version of
  // their records, which the app compares when it comes back to know whether anything changed meanwhile.
  get: publicProcedure.query(async ({ ctx }) => {
    const settings = await getSystemSettings();
    return {
      minVersion: {
        android: settings.mobile_min_version_android ?? "",
        ios: settings.mobile_min_version_ios ?? "",
      },
      storeUrl: {
        android: settings.mobile_store_url_android ?? "",
        ios: settings.mobile_store_url_ios ?? "",
      },
      aiOff: aiSwitchesOff(settings),
      // Where someone who cannot sign in writes to; empty when the server has none set.
      support: { email: env.SUPPORT_EMAIL ?? "", whatsapp: env.SUPPORT_WHATSAPP ?? "" },
      // The Cairo day, so no client works out a ledger month from its own clock (golden rule 6).
      today: businessDateKey(),
      ledgerVersion: ctx.user ? await ledgerVersion(ctx.user.type, ctx.user.id) : null,
    };
  }),
});
