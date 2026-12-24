/** Small sound files of a known length, with silence for sound: what the app and WhatsApp send, byte for byte in shape. */

const box = (name: string, ...parts: Buffer[]): Buffer => {
  const body = Buffer.concat(parts);
  const head = Buffer.alloc(8);
  head.writeUInt32BE(body.length + 8, 0);
  head.write(name, 4, "latin1");
  return Buffer.concat([head, body]);
};
const words = (...values: number[]): Buffer => {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32BE(value, i * 4));
  return bytes;
};

/** An m4a as the app records it: AAC at 16 kHz, `bytesPerSecond` of data (the app's 48 kbit/s is 6,000). */
export function m4aOf(seconds: number, bytesPerSecond = 6_000): Buffer {
  const frames = Math.round((seconds * 16_000) / 1024);
  const table = box("stbl", box("stts", words(0, 1, frames, 1024)), box("stsz", words(0, 0, frames), Buffer.alloc(frames * 4)));
  const track = box("trak", box("mdia",
    box("mdhd", words(0, 0, 0, 16_000, frames * 1024, 0)),
    box("hdlr", words(0, 0), Buffer.from("soun"), Buffer.alloc(12)),
    box("minf", table)));
  return Buffer.concat([box("ftyp", Buffer.from("M4A \0\0\0\0")), box("mdat", Buffer.alloc(Math.round(seconds * bytesPerSecond))), box("moov", track)]);
}

/** A WhatsApp voice note: Opus in Ogg, packets of 20 ms, one second a page, `packetBytes` each (up to 254). */
export function oggOf(seconds: number, packetBytes = 40): Buffer {
  const page = (packets: Buffer[]): Buffer => {
    const head = Buffer.alloc(27);
    head.write("OggS", 0, "latin1");
    head[26] = packets.length;
    return Buffer.concat([head, Buffer.from(packets.map((packet) => packet.length)), ...packets]);
  };
  const packet = Buffer.alloc(packetBytes);
  packet[0] = 9 << 3; // SILK wideband, 20 ms, one frame
  return Buffer.concat([
    page([Buffer.from("OpusHead\x01\x01\0\0\0\0\0\0\0\0\0", "latin1")]),
    page([Buffer.from("OpusTags\0\0\0\0\0\0\0\0", "latin1")]),
    ...Array.from({ length: Math.floor(seconds) }, () => page(Array.from({ length: 50 }, () => packet))),
  ]);
}
