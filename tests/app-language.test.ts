import { describe, expect, it } from "vitest";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { TRPCError } from "@trpc/server";
import { parseVoiceClientMessage } from "../contracts/voice-protocol";
import { createContext } from "../api/context";
import { publicProcedure, router } from "../api/middleware";

/** The language header from the request to the answer (decision 0088). */
const app = router({
  answer: publicProcedure.query(() => ({ success: true, message: "الجلسة خلصت. سجّل دخولك تاني.", name: "سجّل دخولك الأول." })),
  refuse: publicProcedure.query(() => {
    throw new TRPCError({ code: "BAD_REQUEST", message: "سجّل دخولك الأول." });
  }),
});

async function call(path: string, headers: Record<string, string>) {
  const response = await fetchRequestHandler({
    endpoint: "/api/trpc",
    req: new Request(`http://test/api/trpc/${path}`, { headers }),
    router: app,
    createContext: ({ req, resHeaders }) => createContext({ req, resHeaders } as Parameters<typeof createContext>[0]),
  });
  return JSON.parse(await response.text());
}

const ARABIC = /[\u0600-\u06FF]/;

describe("the app's language on the API", () => {
  it("translates an error and an answer's message for an app in English, and only those", async () => {
    const refused = await call("refuse", { "x-app-language": "en" });
    expect(refused.error.message).not.toMatch(ARABIC);
    const answered = await call("answer", { "x-app-language": "en" });
    expect(answered.result.data.message).not.toMatch(ARABIC);
    expect(answered.result.data.name).toBe("سجّل دخولك الأول.");
  });

  it("stays Arabic without the header, whatever the browser's own language is", async () => {
    const refused = await call("refuse", { "accept-language": "en-US" });
    expect(refused.error.message).toBe("سجّل دخولك الأول.");
    expect((await call("refuse", { "x-app-language": "ar" })).error.message).toBe("سجّل دخولك الأول.");
  });

  it("is read from the call's first frame, and an older app sends none", () => {
    const hello = { type: "hello", v: 2, codecs: ["pcm16"], client: "ios", ticket: "t".repeat(32) };
    const parsed = parseVoiceClientMessage(JSON.stringify({ ...hello, language: "en" }));
    expect(parsed).toMatchObject({ language: "en" });
    expect(parseVoiceClientMessage(JSON.stringify(hello))).not.toHaveProperty("language");
  });
});
