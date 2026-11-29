import { describe, expect, it, vi } from "vitest";

// No server keys from the environment: every key here comes from the settings the test passes.
vi.mock("./env", () => ({ env: { GEMINI_API_KEY: "", GROQ_API_KEY: "" } }));

import { resolveSpeechRoutes, speechPlanOf } from "./speech-routes";

const keys = { ai_api_key: "gem-main", groq_api_key: "groq-key" };

describe("speech routes follow the console", () => {
  it("gives Pro and Ultra Pro's settings, and Free its own", () => {
    expect(speechPlanOf("ultra")).toBe("pro");
    expect(speechPlanOf("pro")).toBe("pro");
    expect(speechPlanOf("free")).toBe("free");
    expect(speechPlanOf(undefined)).toBe("free");
  });

  it("uses the Free plan's own model, not Pro's", () => {
    const routes = resolveSpeechRoutes({ ...keys, free_stt_model: "gemini-3.5-flash-lite", pro_stt_model: "gemini-3.5-flash" }, "free");
    expect(routes[0]).toMatchObject({ provider: "gemini", model: "gemini-3.5-flash-lite", apiKey: "gem-main" });
  });

  it("honours the service, the key slot and the speech keys", () => {
    const cfg = { ...keys, stt_api_key: "speech-1", stt_api_key_2: "speech-2", pro_stt_model: "gemini-3.5-flash", pro_stt_key_slot: "key2" };
    expect(resolveSpeechRoutes(cfg, "pro")[0]).toMatchObject({ model: "gemini-3.5-flash", apiKey: "speech-2", slot: "key2" });
    const groq = resolveSpeechRoutes({ ...keys, free_stt_provider: "groq", free_stt_model: "whisper-large-v3-turbo" }, "free");
    expect(groq[0]).toMatchObject({ provider: "groq", model: "whisper-large-v3-turbo", apiKey: "groq-key", slot: null });
  });

  it("tries the fallback model next, on the second key too when there is one, without repeats", () => {
    const cfg = { ...keys, ai_api_key_2: "gem-second", pro_stt_model: "gemini-3.5-flash", stt_fallback_model: "gemini-3.5-flash-lite" };
    expect(resolveSpeechRoutes(cfg, "pro").map((r) => `${r.model}@${r.apiKey}`)).toEqual([
      "gemini-3.5-flash@gem-main",
      "gemini-3.5-flash-lite@gem-main",
      "gemini-3.5-flash-lite@gem-second",
    ]);
    // The same model as primary and fallback is asked once per key.
    const same = resolveSpeechRoutes({ ...keys, pro_stt_model: "gemini-3.5-flash-lite", stt_fallback_model: "gemini-3.5-flash-lite" }, "pro");
    expect(same).toHaveLength(1);
  });

  it("leaves out a route with no key", () => {
    expect(resolveSpeechRoutes({ ai_api_key: "gem-main", free_stt_provider: "groq", free_stt_model: "whisper-large-v3" }, "free")
      .every((route) => route.provider === "gemini")).toBe(true);
  });
});
