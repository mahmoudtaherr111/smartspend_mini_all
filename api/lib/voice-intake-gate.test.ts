/**
 * What a recording is held to before it is paid for: the plan's seconds, by the length measured from the file, and the
 * kinds and size of file that are read. api/services/recording/speech.ts applies it for the app and for WhatsApp.
 */
import { describe, it, expect } from "vitest";
import {
  checkVoiceIntake,
  normalizeAudioMime,
  resolveVoiceLimits,
  speechTokens,
  MAX_AUDIO_BASE64_LENGTH,
} from "./voice-intake-gate";

/** Base64 of roughly `seconds` worth of the app's own recording bitrate. */
function audioOf(seconds: number, bytesPerSecond = 4_096): string {
  const bytes = Math.max(1, Math.round(seconds * bytesPerSecond));
  return "A".repeat(Math.ceil((bytes * 4) / 3));
}

const FREE = { monthly: 300, perRequest: 60 };

describe("per-plan limits are read per plan", () => {
  const settings = {
    voice_limit_free: "300",
    voice_limit_pro: "1800",
    voice_limit_ultra: "0",
    voice_per_req_free: "60",
    voice_per_req_pro: "180",
    voice_per_req_ultra: "300",
  };

  it.each([
    ["free", 300, 60],
    ["pro", 1800, 180],
    ["ultra", 0, 300],
  ])("gives %s its own numbers", (plan, monthly, perRequest) => {
    expect(resolveVoiceLimits(settings, plan)).toEqual({ monthly, perRequest });
  });

  it("falls back to the free row for a plan nobody configured", () => {
    expect(resolveVoiceLimits(settings, "enterprise")).toEqual({ monthly: 300, perRequest: 60 });
  });

  it("survives a settings row that is not a number", () => {
    expect(resolveVoiceLimits({ voice_limit_free: "abc" }, "free").monthly).toBe(300);
  });
});

describe("the measured length", () => {
  const at = (measuredSeconds: number | null) =>
    checkVoiceIntake({ plan: "free", mimeType: "audio/mp4", audioBase64: audioOf(5), measuredSeconds, usedSeconds: 0, limits: FREE });

  it.each([0, -1, Number.NaN, null])("refuses a file with no length to read (%s)", (seconds) => {
    expect(at(seconds)).toMatchObject({ allowed: false, reason: "invalid_duration" });
  });
  it("is charged in whole seconds, at least one", () => {
    expect(at(5.8).billableSeconds).toBe(6);
    expect(at(0.3)).toMatchObject({ allowed: true, billableSeconds: 1 });
  });
  it("is held to the plan's seconds a recording, with room for the recorder's own stop", () => {
    expect(at(61.4).allowed).toBe(true);
    expect(at(63)).toMatchObject({ allowed: false, reason: "per_request_limit" });
  });
});

describe("the monthly balance is actually compared", () => {
  it("refuses a user who has already spent the month", () => {
    const verdict = checkVoiceIntake({
      plan: "free",
      mimeType: "audio/mp4",
      audioBase64: audioOf(10),
      measuredSeconds: 10,
      usedSeconds: 300,
      limits: FREE,
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe("monthly_limit_reached");
  });

  it("refuses a recording that would overrun what is left", () => {
    const verdict = checkVoiceIntake({
      plan: "free",
      mimeType: "audio/mp4",
      audioBase64: audioOf(40),
      measuredSeconds: 40,
      usedSeconds: 280,
      limits: FREE,
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe("monthly_limit_exceeded");
    expect(verdict.message).toContain("20");
  });

  it("takes a recording the phone stopped at what was left, with room for its own stop", () => {
    const at = (measuredSeconds: number, usedSeconds: number) =>
      checkVoiceIntake({ plan: "free", mimeType: "audio/mp4", audioBase64: audioOf(20), measuredSeconds, usedSeconds, limits: FREE });
    expect(at(20.6, 280)).toMatchObject({ allowed: true, billableSeconds: 21, remainingAfter: 0 });
    expect(at(23, 280)).toMatchObject({ allowed: false, reason: "monthly_limit_exceeded" });
    expect(at(1, 300)).toMatchObject({ allowed: false, reason: "monthly_limit_reached" });
  });

  it("lets an unlimited plan through and reports no remaining figure", () => {
    const verdict = checkVoiceIntake({
      plan: "ultra",
      mimeType: "audio/mp4",
      audioBase64: audioOf(120),
      measuredSeconds: 120,
      usedSeconds: 100_000,
      limits: { monthly: 0, perRequest: 300 },
    });
    expect(verdict.allowed).toBe(true);
    expect(verdict.remainingAfter).toBe(-1);
  });

  it("accepts an ordinary recording well inside the budget (positive control)", () => {
    const verdict = checkVoiceIntake({
      plan: "free",
      mimeType: "audio/mp4",
      audioBase64: audioOf(8),
      measuredSeconds: 8,
      usedSeconds: 30,
      limits: FREE,
    });
    expect(verdict.allowed).toBe(true);
    expect(verdict.reason).toBeUndefined();
    expect(verdict.remainingAfter).toBeGreaterThan(0);
  });
});

describe("content type and size are policy, not decoration", () => {
  it.each([
    "audio/mp4",
    "audio/mp4;codecs=opus",
    "audio/mp4",
    "audio/mpeg",
    "audio/wav",
    "AUDIO/M4A",
  ])("accepts %s", (mimeType) => {
    const verdict = checkVoiceIntake({
      plan: "free", mimeType, audioBase64: audioOf(5),
      measuredSeconds: 5, usedSeconds: 0, limits: FREE,
    });
    expect(verdict.allowed).toBe(true);
  });

  it.each(["video/mp4", "application/octet-stream", "text/plain", "", "image/png"])(
    "refuses %s",
    (mimeType) => {
      const verdict = checkVoiceIntake({
        plan: "free", mimeType, audioBase64: audioOf(5),
        measuredSeconds: 5, usedSeconds: 0, limits: FREE,
      });
      expect(verdict.allowed).toBe(false);
      expect(verdict.reason).toBe("unsupported_media_type");
    },
  );

  it("normalises a codec parameter rather than rejecting on it", () => {
    expect(normalizeAudioMime("audio/mp4;codecs=opus")).toBe("audio/mp4");
  });

  it("measures size on the payload, not on the data: header", () => {
    const payload = "A".repeat(MAX_AUDIO_BASE64_LENGTH + 10);
    const verdict = checkVoiceIntake({
      plan: "ultra",
      mimeType: "audio/mp4",
      audioBase64: `data:audio/mp4;base64,${payload}`,
      measuredSeconds: 10,
      usedSeconds: 0,
      limits: { monthly: 0, perRequest: 100_000 },
    });
    expect(verdict.allowed).toBe(false);
    expect(verdict.reason).toBe("payload_too_large");
  });
});

describe("what a recording may cost", () => {
  it("is worked out from its length", () => {
    expect(speechTokens(60)).toEqual({ input: 60 * 32 + 64, output: 60 * 8 + 64 });
  });
});
