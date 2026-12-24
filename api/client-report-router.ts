/**
 * What the phone app tells the server about itself. A Dart error is printed on the phone and dropped, and the stores only
 * list native crashes, so the app sends the class of the error, where its code was and on which screen. It never sends an
 * error's message, which can quote an amount, a name or a message's text; what arrives is filtered again here.
 */
import { z } from "zod";
import { createLogger } from "./lib/log";
import { createRateLimiter } from "./lib/rate-limit";
import { publicProcedure, router } from "./middleware";

const log = createLogger("app-crash");

/** One phone in a loop, or a stranger with a script, must not fill the error reporter. */
const perAddress = createRateLimiter(30, 60 * 60_000);
const everybody = createRateLimiter(600, 60 * 60_000);

/** A Dart frame: `#3      _Sheet._save.<anonymous closure> (package:smartspend/sheet.dart:12:5)`. Nothing else passes. */
const FRAME = /^#\d+\s+((?:new )?(?:[\w$.[\]=+*/%~^|&-]|<anonymous closure>|<[\w$, ]{0,80}>){1,80})\s+\(((?:package|dart):[\w./-]{1,200}(?::\d{1,7}){0,2})\)$/;

/** A class name, generics included. */
const ERROR_CLASS = /^_?[A-Za-z][\w$<>, ?]{0,80}$/;

export const clientReportRouter = router({
  crash: publicProcedure
    .input(
      z.object({
        appVersion: z.string().max(20).regex(/^[\w.+-]*$/),
        platform: z.enum(["android", "ios"]),
        // The route's pattern (`/wallets/:id`), never the address with its values.
        screen: z.string().max(80).regex(/^[A-Za-z_/:-]*$/),
        error: z.string().regex(ERROR_CLASS),
        stack: z.array(z.string().max(400)).max(40),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await perAddress.hit(`app-crash:${ctx.ip}`);
      await everybody.hit("app-crash:all");

      const frames = input.stack.flatMap((line) => {
        const frame = FRAME.exec(line);
        return frame ? [`    at ${frame[1].trim()} (${frame[2]})`] : [];
      });
      const crash = new Error(`${input.platform} ${input.appVersion} on ${input.screen || "an unknown screen"}`);
      crash.name = `App ${input.error}`;
      // The reporter groups by these frames, so one fault is one entry however many phones hit it.
      crash.stack = [`${crash.name}: ${crash.message}`, ...frames].join("\n");
      log.error(
        {
          err: crash,
          event: "app.crash",
          screen: input.screen,
          appVersion: input.appVersion,
          platform: input.platform,
          userId: ctx.user?.id,
          userType: ctx.user?.type,
        },
        "The app reported an error",
      );
      return { received: true };
    }),
});
