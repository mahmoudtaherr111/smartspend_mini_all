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

  it("counts sound that goes on behind a byte that is not a frame", () => {
    // 8 kbit/s at 16 kHz: 64 bytes a frame of 64 ms.
    const aac = (frames: number) =>
      Buffer.concat(Array.from({ length: frames }, () => Buffer.from([0xff, 0xf1, 8 << 2, 0, 64 >> 3, (64 & 7) << 5, 0, ...Array(57).fill(0)])));
    const mp3 = (frames: number) =>
      Buffer.concat(Array.from({ length: frames }, () => Buffer.concat([Buffer.from([0xff, 0xfb, 0x90, 0]), Buffer.alloc(413)])));
    const junk = Buffer.from([0]);
    expect(audioSeconds(Buffer.concat([aac(16), junk, aac(3_000)]))).toBeGreaterThan(192);
    expect(audioSeconds(Buffer.concat([mp3(40), junk, mp3(400)]))).toBeGreaterThan(11);
    expect(audioSeconds(Buffer.concat([oggOf(1), junk, oggOf(60)]))).toBeGreaterThan(61);
    // A small tag at the end adds next to nothing.
    expect(audioSeconds(Buffer.concat([mp3(100), Buffer.from("TAG"), Buffer.alloc(125)]))).toBeCloseTo((100 * 1152) / 44_100, 0);
  });

  it("counts the first packet of a page that does not go on with the one before", () => {
    const page = (laces: number[], body: Buffer) => {
      const head = Buffer.alloc(27);
      head.write("OggS", 0, "latin1");
      head[26] = laces.length;
      return Buffer.concat([head, Buffer.from(laces), body]);
    };
    // 60 ms packets: one left open at the end of its page, then a page of its own.
    const open = page([255], Buffer.concat([Buffer.from([3 << 3]), Buffer.alloc(254)]));
    const whole = page([40], Buffer.concat([Buffer.from([3 << 3]), Buffer.alloc(39)]));
    const start = oggOf(1);
    expect(audioSeconds(Buffer.concat([start, ...Array.from({ length: 50 }, () => [open, whole]).flat()]))).toBeCloseTo(1 + 100 * 0.06, 5);
    // Marked as going on, it is the same packet.
    whole[5] = 1;
    expect(audioSeconds(Buffer.concat([start, ...Array.from({ length: 50 }, () => [open, whole]).flat()]))).toBeCloseTo(1 + 50 * 0.06, 5);
  });

  it("knows no length for noise, or for a file with far more in it than its frames", () => {
    expect(audioSeconds(Buffer.alloc(9_000, 7))).toBeNull();
    expect(audioSeconds(Buffer.concat([oggOf(1), Buffer.alloc(5_000_000)]))).toBeNull();
    expect(audioSeconds(Buffer.alloc(3))).toBeNull();
  });
});
