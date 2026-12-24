import { describe, expect, it } from "vitest";
import { m4aOf, oggOf } from "../../tests/helpers/audio-files";
import { audioSeconds } from "./audio-length";

describe("the length of a recording, from its own frames", () => {
  it("reads what the app records and what WhatsApp sends", () => {
    expect(audioSeconds(m4aOf(7))).toBeCloseTo(7, 1);
    expect(audioSeconds(oggOf(12))).toBeCloseTo(12, 5);
  });

  it("counts frames, whatever the file's clock says", () => {
    const file = m4aOf(3_600, 1_000);
    const at = file.indexOf("mdhd") + 4 + 12;
    file.writeUInt32BE(4_000_000_000, at);
    // An hour of frames, at the most 48,000 samples a second.
    expect(audioSeconds(file)).toBeGreaterThan(1_100);
  });

  it("reads plain WAV, AAC and MP3 frames", () => {
    const wav = Buffer.alloc(44 + 32_000 * 3);
    wav.write("RIFF", 0, "latin1");
    wav.write("WAVEfmt ", 8, "latin1");
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(16_000, 24);
    wav.writeUInt16LE(16, 34);
    expect(audioSeconds(wav)).toBeCloseTo(3, 1);

    // 16 kHz, 100 bytes a frame, 64 ms each.
    const adts = Buffer.concat(Array.from({ length: 50 }, () => Buffer.from([0xff, 0xf1, 8 << 2, 0, 100 >> 3, (100 & 7) << 5, 0, ...Array(93).fill(0)])));
    expect(audioSeconds(adts)).toBeCloseTo(3.2, 3);

    // MPEG-1 layer III, 128 kbit/s, 44.1 kHz: 417 bytes a frame.
    const mp3 = Buffer.concat(Array.from({ length: 100 }, () => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0]), Buffer.alloc(413)])));
    expect(audioSeconds(mp3)).toBeCloseTo((100 * 1152) / 44_100, 3);
  });

  it("knows no length for noise, or for a file with far more in it than its frames", () => {
    expect(audioSeconds(Buffer.alloc(9_000, 7))).toBeNull();
    expect(audioSeconds(Buffer.concat([oggOf(1), Buffer.alloc(5_000_000)]))).toBeNull();
    expect(audioSeconds(Buffer.alloc(3))).toBeNull();
  });
});
