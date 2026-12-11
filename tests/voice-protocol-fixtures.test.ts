import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseVoiceClientMessage } from "../contracts/voice-protocol";

/**
 * The Flutter app's reference messages (mobile/app/test/fixtures/voice_protocol_messages.json) read by the server too:
 * both clients of the contract hold one list, so a change on either side fails a test on the other.
 */
const fixture = JSON.parse(readFileSync("mobile/app/test/fixtures/voice_protocol_messages.json", "utf8")) as {
  server?: Record<string, unknown[]>;
  client?: Record<string, unknown[]>;
};

describe("the voice protocol's shared reference messages", () => {
  it("parses every client message the app sends", () => {
    const client = Object.values(fixture.client ?? {}).flat();
    expect(client.length).toBeGreaterThan(0);
    for (const message of client) expect(parseVoiceClientMessage(JSON.stringify(message)), JSON.stringify(message)).not.toBeNull();
  });

  it("covers the server messages the contract declares", () => {
    const types = Object.keys(fixture.server ?? {});
    for (const type of ["ready", "state", "caption", "card", "interrupted", "notice", "ended", "error", "pong"]) expect(types).toContain(type);
  });
});

describe("audio_issue", () => {
  it("takes a platform code and refuses free text", () => {
    expect(parseVoiceClientMessage(JSON.stringify({ type: "audio_issue", code: "engine-start:com.apple.coreaudio.avfaudio:-10875" }))).not.toBeNull();
    expect(parseVoiceClientMessage(JSON.stringify({ type: "audio_issue", code: "دفعت ٥٠ جنيه" }))).toBeNull();
    expect(parseVoiceClientMessage(JSON.stringify({ type: "audio_issue", code: "x".repeat(81) }))).toBeNull();
  });
});

describe("audio_stats", () => {
  it("takes counts, flags and short codes, and refuses text or odd keys", () => {
    expect(parseVoiceClientMessage(JSON.stringify({ type: "audio_stats", stats: { micFrames: 3, engineRunning: false, route: "speaker" } }))).not.toBeNull();
    expect(parseVoiceClientMessage(JSON.stringify({ type: "audio_stats", stats: { note: "دفعت خمسين" } }))).toBeNull();
    expect(parseVoiceClientMessage(JSON.stringify({ type: "audio_stats", stats: { "bad key": 1 } }))).toBeNull();
  });
});
