/**
 * How long a recording is, counted from the frames in its own bytes: what a phone or a message says about it is never
 * asked. Null for a file that is not one of the kinds read here, or that holds far more than its frames account for.
 * What follows the last frame that could be read is counted as sound too: a decoder may find more frames in it.
 *
 * Read: m4a/mp4 (the app), Ogg Opus (WhatsApp voice notes), ADTS AAC, MP3 and PCM WAV.
 */

/** The richest compressed sound anybody records, 320 kbit/s; more bytes a second than this are not sound we counted. */
const MAX_COMPRESSED_BYTES_PER_SECOND = 40_000;
/** Room for headers, tags and a cover picture. */
const EXTRA_BYTES = 200_000;
/** The thinnest speech a voice codec makes, 6 kbit/s: how bytes nobody could read as frames are turned into seconds. */
const THINNEST_BYTES_PER_SECOND = 750;

/** Counted frames, and where the last of them ended. */
interface Frames {
  seconds: number;
  end: number;
}

const ascii = (bytes: Buffer, at: number, length: number) => bytes.toString("latin1", at, at + length);

/** The sound of one Opus packet, from its first byte (RFC 6716, 3.1). */
function opusPacketSeconds(first: number, second: number): number {
  const config = first >> 3;
  const frameMs = config < 12 ? [10, 20, 40, 60][config & 3] : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3];
  const code = first & 3;
  const frames = code === 0 ? 1 : code === 3 ? second & 63 : 2;
  return (frameMs * frames) / 1000;
}

function oggOpusFrames(bytes: Buffer): Frames | null {
  let at = 0;
  let seconds = 0;
  let opus = false;
  let continued = false;
  while (at + 27 <= bytes.length && ascii(bytes, at, 4) === "OggS") {
    const segments = bytes[at + 26];
    let packet = at + 27 + segments;
    if (packet > bytes.length) return null;
    let size = 0;
    // A page that does not say it goes on with the last packet begins a new one, whatever the page before left open.
    continued &&= (bytes[at + 5] & 1) === 1;
    for (let i = 0; i < segments; i += 1) {
      const lace = bytes[at + 27 + i];
      size += lace;
      const ends = lace < 255;
      if (!ends && i < segments - 1) continue;
      if (size > 0 && !continued && packet + 1 < bytes.length) {
        const head = ascii(bytes, packet, 8);
        if (head === "OpusHead") opus = true;
        else if (head !== "OpusTags") seconds += opusPacketSeconds(bytes[packet], bytes[packet + 1]);
      }
      // A packet that goes on in the next page was counted where it began.
      continued = !ends;
      packet += size;
      size = 0;
    }
    at = packet;
  }
  return opus ? { seconds, end: at } : null;
}

/** The boxes inside `[from, to)` of an MP4 file: name and the range of what each holds. */
function* boxes(bytes: Buffer, from: number, to: number): Generator<{ name: string; from: number; to: number }> {
  let at = from;
  while (at + 8 <= to) {
    let size = bytes.readUInt32BE(at);
    let head = 8;
    if (size === 1) {
      if (at + 16 > to) return;
      size = Number(bytes.readBigUInt64BE(at + 8));
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) return;
    yield { name: ascii(bytes, at + 4, 4), from: at + head, to: at + size };
    at += size;
  }
}

function boxAt(bytes: Buffer, range: { from: number; to: number }, path: string[]): { from: number; to: number } | null {
  let here = range;
  for (const name of path) {
    const next = [...boxes(bytes, here.from, here.to)].find((box) => box.name === name);
    if (!next) return null;
    here = next;
  }
  return here;
}

/** The track's length by its own clock, and by its number of AAC frames at 1,024 samples each: the longer of the two. */
function trackSeconds(bytes: Buffer, track: { from: number; to: number }): number | null {
  const mdhd = boxAt(bytes, track, ["mdia", "mdhd"]);
  const table = boxAt(bytes, track, ["mdia", "minf", "stbl"]);
  const stts = table && boxAt(bytes, table, ["stts"]);
  const stsz = table && boxAt(bytes, table, ["stsz"]);
  if (!mdhd || !stts || !stsz) return null;
  const clockAt = mdhd.from + (bytes[mdhd.from] === 1 ? 20 : 12);
  if (clockAt + 4 > mdhd.to || stts.from + 8 > stts.to || stsz.from + 12 > stsz.to) return null;
  const clock = bytes.readUInt32BE(clockAt);
  if (clock <= 0) return null;
  let ticks = 0;
  const entries = Math.min(bytes.readUInt32BE(stts.from + 4), Math.floor((stts.to - stts.from - 8) / 8));
  for (let i = 0; i < entries; i += 1) {
    const at = stts.from + 8 + i * 8;
    ticks += bytes.readUInt32BE(at) * bytes.readUInt32BE(at + 4);
  }
  // 48 kHz is the fastest a voice is recorded at: a clock that claims more would make the frames look shorter.
  const frames = bytes.readUInt32BE(stsz.from + 8);
  return Math.max(ticks / clock, (frames * 1024) / Math.min(clock, 48_000));
}

function mp4Frames(bytes: Buffer): Frames | null {
  const file = { from: 0, to: bytes.length };
  // A file cut into fragments keeps its frames elsewhere.
  if ([...boxes(bytes, 0, bytes.length)].some((box) => box.name === "moof")) return null;
  const moov = boxAt(bytes, file, ["moov"]);
  if (!moov) return null;
  let seconds = 0;
  for (const track of boxes(bytes, moov.from, moov.to)) {
    if (track.name !== "trak") continue;
    const handler = boxAt(bytes, track, ["mdia", "hdlr"]);
    if (!handler || ascii(bytes, handler.from + 8, 4) !== "soun") continue;
    const length = trackSeconds(bytes, track);
    if (length === null) return null;
    seconds += length;
  }
  // A player takes only the frames the tables point at: bytes outside them are never heard.
  return seconds > 0 ? { seconds, end: bytes.length } : null;
}

const AAC_RATES = [96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000, 7_350];

function adtsFrames(bytes: Buffer, from: number): Frames | null {
  let at = from;
  let seconds = 0;
  while (at + 7 <= bytes.length && bytes[at] === 0xff && (bytes[at + 1] & 0xf6) === 0xf0) {
    const rate = AAC_RATES[(bytes[at + 2] >> 2) & 15];
    const size = ((bytes[at + 3] & 3) << 11) | (bytes[at + 4] << 3) | (bytes[at + 5] >> 5);
    if (!rate || size < 7) return null;
    seconds += (((bytes[at + 6] & 3) + 1) * 1024) / rate;
    at += size;
  }
  return seconds > 0 ? { seconds, end: at } : null;
}

const MP3_KBPS: Record<string, number[]> = {
  "1-1": [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  "1-2": [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  "1-3": [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  "2-1": [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  "2-2": [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

function mp3Frames(bytes: Buffer, from: number): Frames | null {
  let at = from;
  let seconds = 0;
  while (at + 4 <= bytes.length && bytes[at] === 0xff && (bytes[at + 1] & 0xe0) === 0xe0) {
    const version = (bytes[at + 1] >> 3) & 3;
    const layer = 4 - ((bytes[at + 1] >> 1) & 3);
    const rate = [44_100, 48_000, 32_000][(bytes[at + 2] >> 2) & 3];
    if (version === 1 || layer === 4 || !rate) return null;
    const first = version === 3;
    const kbps = MP3_KBPS[first ? `1-${layer}` : layer === 1 ? "2-1" : "2-2"][bytes[at + 2] >> 4];
    if (!kbps) return null;
    const hertz = first ? rate : version === 2 ? rate / 2 : rate / 4;
    const samples = layer === 1 ? 384 : layer === 3 && !first ? 576 : 1152;
    const padding = (bytes[at + 2] >> 1) & 1;
    at += layer === 1 ? (Math.floor((12 * kbps * 1000) / hertz) + padding) * 4 : Math.floor(((samples / 8) * kbps * 1000) / hertz) + padding;
    seconds += samples / hertz;
  }
  return seconds > 0 ? { seconds, end: at } : null;
}

/** Plain PCM only: the length is the file's own size over what a second of it takes. */
function wavSeconds(bytes: Buffer): number | null {
  if (bytes.length < 44 || ascii(bytes, 8, 4) !== "WAVE") return null;
  for (let at = 12; at + 8 <= bytes.length; ) {
    const size = bytes.readUInt32LE(at + 4);
    if (ascii(bytes, at, 4) === "fmt " && at + 24 <= bytes.length) {
      const [kind, channels, rate, bits] = [bytes.readUInt16LE(at + 8), bytes.readUInt16LE(at + 10), bytes.readUInt32LE(at + 12), bytes.readUInt16LE(at + 22)];
      if (kind !== 1 || channels < 1 || channels > 2 || rate < 8_000 || rate > 48_000 || (bits !== 8 && bits !== 16)) return null;
      return bytes.length / (rate * channels * (bits / 8));
    }
    at += 8 + size + (size & 1);
  }
  return null;
}

export function audioSeconds(bytes: Buffer): number | null {
  if (bytes.length < 12) return null;
  if (ascii(bytes, 0, 4) === "RIFF") return wavSeconds(bytes);
  let start = 0;
  if (ascii(bytes, 0, 3) === "ID3") {
    start = 10 + ((bytes[6] & 127) << 21) + ((bytes[7] & 127) << 14) + ((bytes[8] & 127) << 7) + (bytes[9] & 127);
  }
  const frames =
    ascii(bytes, 0, 4) === "OggS"
      ? oggOpusFrames(bytes)
      : ascii(bytes, 4, 4) === "ftyp"
        ? mp4Frames(bytes)
        : bytes[start] === 0xff
          ? (adtsFrames(bytes, start) ?? mp3Frames(bytes, start))
          : null;
  if (!frames || !(frames.seconds > 0)) return null;
  if (bytes.length > frames.seconds * MAX_COMPRESSED_BYTES_PER_SECOND + EXTRA_BYTES) return null;
  return frames.seconds + Math.max(0, bytes.length - frames.end) / THINNEST_BYTES_PER_SECOND;
}
