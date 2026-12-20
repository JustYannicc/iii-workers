// How long a clip plays, read from the file itself, never from what the provider says: the
// samples a decoder puts out, divided by the rate. MP3 counts its frames and takes off the
// encoder's delay and padding where a LAME header records them (as ffmpeg does); Ogg takes
// the last page's granule position; WAV and raw PCM their data's size. Pure: bytes in, seconds
// out, or why it cannot be told. Bit fields are read with division and remainder.

export type Measured =
  | { readonly ok: true; readonly seconds: number }
  | { readonly ok: false; readonly why: string };

const fail = (why: string): Measured => ({ ok: false, why });
const ok = (seconds: number): Measured => ({ ok: true, seconds });

/** Bits `from` (lowest first) of a byte, `count` of them. */
const bits = (byte: number, from: number, count: number) =>
  Math.floor(byte / 2 ** from) % 2 ** count;

class Reader {
  readonly bytes: Uint8Array;
  private readonly view: DataView;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get length() {
    return this.bytes.length;
  }

  byte(at: number) {
    return at < this.bytes.length ? this.view.getUint8(at) : 0;
  }

  text(at: number, length: number) {
    return String.fromCodePoint(...this.bytes.subarray(at, at + length));
  }

  u16le(at: number) {
    return at + 2 <= this.bytes.length ? this.view.getUint16(at, true) : 0;
  }

  u32le(at: number) {
    return at + 4 <= this.bytes.length ? this.view.getUint32(at, true) : 0;
  }

  u32be(at: number) {
    return at + 4 <= this.bytes.length ? this.view.getUint32(at, false) : 0;
  }
}

const UNSIZED = 0xff_ff_ff_ff;

const wav = (b: Reader): Measured => {
  let at = 12;
  let rate = 0;
  let align = 0;
  while (at + 8 <= b.length) {
    const id = b.text(at, 4);
    const size = b.u32le(at + 4);
    if (id === "fmt ") {
      rate = b.u32le(at + 12);
      align = b.u16le(at + 20);
    } else if (id === "data") {
      if (rate === 0 || align === 0) {
        return fail("the WAV file has its data before its format");
      }
      // A streamed WAV may say 0 or 0xFFFFFFFF: then the data runs to the end of the file.
      const available = b.length - at - 8;
      const length =
        size === 0 || size === UNSIZED ? available : Math.min(size, available);
      return ok(Math.floor(length / align) / rate);
    }
    at += 8 + size + (size % 2);
  }
  return fail("the WAV file has no data chunk");
};

const BITRATES_V1 = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320,
];
const BITRATES_V2 = [
  0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160,
];
const RATES = [44_100, 48_000, 32_000];
const MPEG1 = 3;
const MPEG25 = 0;
const LAYER3 = 1;

interface Frame {
  readonly length: number;
  readonly samples: number;
  readonly rate: number;
  readonly mono: boolean;
  readonly mpeg1: boolean;
  /** A 16-bit CRC follows the header (its protection bit is 0). */
  readonly protected: boolean;
}

/** How much MPEG-2 and 2.5 divide MPEG-1's sample rates by. */
const rateDivisor = (version: number) => {
  if (version === MPEG1) {
    return 1;
  }
  return version === MPEG25 ? 4 : 2;
};

/** An MPEG-1/2/2.5 layer III frame header at `at`, or undefined. */
const frameAt = (b: Reader, at: number): Frame | undefined => {
  const h1 = b.byte(at + 1);
  const h2 = b.byte(at + 2);
  if (at + 4 > b.length || b.byte(at) !== 0xff || bits(h1, 5, 3) !== 7) {
    return undefined;
  }
  const version = bits(h1, 3, 2);
  const layer = bits(h1, 1, 2);
  const bitrateIndex = bits(h2, 4, 4);
  const rateIndex = bits(h2, 2, 2);
  if (
    version === 1 ||
    layer !== LAYER3 ||
    bitrateIndex === 0 ||
    bitrateIndex === 15 ||
    rateIndex === 3
  ) {
    return undefined;
  }
  const mpeg1 = version === MPEG1;
  const rate = (RATES[rateIndex] ?? 0) / rateDivisor(version);
  const kbps = (mpeg1 ? BITRATES_V1 : BITRATES_V2)[bitrateIndex] ?? 0;
  const samples = mpeg1 ? 1152 : 576;
  const length =
    Math.floor(((samples / 8) * kbps * 1000) / rate) + bits(h2, 1, 1);
  const mono = bits(b.byte(at + 3), 6, 2) === 3;
  return {
    length,
    mono,
    mpeg1,
    protected: bits(h1, 0, 1) === 0,
    rate,
    samples,
  };
};

/** Bytes after a frame's header before a Xing/Info tag: its CRC, when protected, and side information. */
const sideLength = (frame: Frame) => {
  const crc = frame.protected ? 2 : 0;
  if (frame.mpeg1) {
    return crc + (frame.mono ? 17 : 32);
  }
  return crc + (frame.mono ? 9 : 17);
};

/** Encoder delay and padding from a Xing/Info frame's LAME tag, when the frame is one. */
const gapless = (b: Reader, at: number, frame: Frame) => {
  const tag = at + 4 + sideLength(frame);
  const id = b.text(tag, 4);
  if (id !== "Xing" && id !== "Info") {
    return null;
  }
  const flags = b.u32be(tag + 4);
  const sizes = [4, 4, 100, 4];
  let lame = tag + 8;
  for (const [index, size] of sizes.entries()) {
    lame += bits(flags, index, 1) === 1 ? size : 0;
  }
  if (!/^(?:LAME|Lavc|Lavf)/u.test(b.text(lame, 4))) {
    return { delay: 0, padding: 0 };
  }
  // Twelve bits of delay, then twelve of padding, 21 bytes into the LAME tag.
  const x = b.byte(lame + 21);
  const y = b.byte(lame + 22);
  const z = b.byte(lame + 23);
  return {
    delay: x * 16 + bits(y, 4, 4),
    padding: bits(y, 0, 4) * 256 + z,
  };
};

/** Where the audio starts: after an ID3v2 tag (and its footer), when there is one. */
const afterId3 = (b: Reader) => {
  if (b.text(0, 3) !== "ID3") {
    return 0;
  }
  const size =
    b.byte(6) * 2 ** 21 + b.byte(7) * 2 ** 14 + b.byte(8) * 2 ** 7 + b.byte(9);
  const footer = bits(b.byte(5), 4, 1) === 1 ? 10 : 0;
  return 10 + size + footer;
};

const mp3 = (b: Reader): Measured => {
  let at = afterId3(b);
  while (at < b.length && frameAt(b, at) === undefined) {
    at += 1;
  }
  const first = frameAt(b, at);
  if (first === undefined) {
    return fail("no MP3 frame was found");
  }
  const trim = gapless(b, at, first);
  if (trim !== null) {
    // The Xing/Info frame carries no audio.
    at += first.length;
  }
  let samples = 0;
  for (
    let frame = frameAt(b, at);
    frame !== undefined && at + frame.length <= b.length;
    frame = frameAt(b, at)
  ) {
    samples += frame.samples;
    at += frame.length;
  }
  if (samples === 0) {
    return fail("the MP3 file has no audio frames");
  }
  // ffmpeg skips delay + 529 samples at the start and stops 529 short of the padding's end
  // (the decoder's own delay shifts both), which leaves the frames' samples less delay and padding.
  const cut = trim === null ? 0 : trim.delay + trim.padding;
  return ok(Math.max(0, samples - cut) / first.rate);
};

interface OggCodec {
  readonly preSkip: number;
  readonly rate: number;
}

/** The codec an Ogg stream's first packet names: Opus counts at 48 kHz less its pre-skip. */
const oggCodec = (b: Reader, start: number): OggCodec | null => {
  if (b.text(start, 8) === "OpusHead") {
    return { preSkip: b.u16le(start + 10), rate: 48_000 };
  }
  if (b.text(start + 1, 6) === "vorbis") {
    return { preSkip: 0, rate: b.u32le(start + 12) };
  }
  return null;
};

const ogg = (b: Reader): Measured => {
  let at = 0;
  let codec: OggCodec | null = null;
  let granule = -1;
  while (at + 27 <= b.length && b.text(at, 4) === "OggS") {
    const segments = b.byte(at + 26);
    let body = 0;
    for (let index = 0; index < segments; index += 1) {
      body += b.byte(at + 27 + index);
    }
    const start = at + 27 + segments;
    codec ??= oggCodec(b, start);
    const low = b.u32le(at + 6);
    const high = b.u32le(at + 10);
    // A page that ends no packet says -1; keep the last real position.
    if (!(low === UNSIZED && high === UNSIZED)) {
      granule = high * 2 ** 32 + low;
    }
    at = start + body;
  }
  if (codec === null || codec.rate === 0) {
    return fail("the Ogg file is neither Opus nor Vorbis");
  }
  if (granule <= 0) {
    return fail("the Ogg file has no audio pages");
  }
  return ok(Math.max(0, granule - codec.preSkip) / codec.rate);
};

/** Raw 16-bit PCM, its rate and channels from the type's parameters (`audio/pcm;rate=24000`). */
const pcm = (b: Reader, mime: string): Measured => {
  const rate = Number(
    /rate=(?<rate>\d+)/u.exec(mime)?.groups?.rate ?? Number.NaN
  );
  const channels = Number(
    /channels=(?<channels>\d+)/u.exec(mime)?.groups?.channels ?? 1
  );
  if (!Number.isFinite(rate) || rate <= 0) {
    return fail(`raw PCM came without its sample rate (${mime})`);
  }
  return ok(Math.floor(b.length / (2 * channels)) / rate);
};

/** Seconds the audio plays, measured from the file; `mime` decides only for raw PCM. */
export const measure = (bytes: Uint8Array, mime: string): Measured => {
  const b = new Reader(bytes);
  if (b.text(0, 4) === "RIFF" && b.text(8, 4) === "WAVE") {
    return wav(b);
  }
  if (b.text(0, 4) === "OggS") {
    return ogg(b);
  }
  if (/pcm|L16/iu.test(mime)) {
    return pcm(b, mime);
  }
  if (
    b.text(0, 3) === "ID3" ||
    frameAt(b, 0) !== undefined ||
    /mpeg|mp3/iu.test(mime)
  ) {
    return mp3(b);
  }
  return fail(`audio of type ${mime} cannot be measured`);
};

const EXTENSIONS: readonly (readonly [RegExp, string])[] = [
  [/mpeg|mp3/iu, "mp3"],
  [/wav/iu, "wav"],
  [/ogg|opus/iu, "ogg"],
  [/pcm|L16/iu, "pcm"],
];

/** The file name ending for a type the router answered with. */
export const extensionOf = (mime: string): string =>
  EXTENSIONS.find(([pattern]) => pattern.test(mime))?.[1] ?? "bin";
