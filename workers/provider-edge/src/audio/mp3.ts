/* oxlint-disable no-bitwise -- a binary format and a hash: their fields and arithmetic are bits. */
// How long an MP3 stream plays: its frames counted, each worth a fixed number of samples. Edge
// sends MPEG-2 Layer III at 24 kHz (576 samples a frame); any MPEG audio stream is read the same.

// Layer III, kbit/s, by the header's index 1 to 14.
const BITRATES = {
  v1: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  v2: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
} as const;
// By the header's version: MPEG 2.5 (0), MPEG 2 (2), MPEG 1 (3).
const SAMPLE_RATES = new Map<number, readonly number[]>([
  [0, [11_025, 12_000, 8000]],
  [2, [22_050, 24_000, 16_000]],
  [3, [44_100, 48_000, 32_000]],
]);

interface Frame {
  readonly length: number;
  readonly samples: number;
  readonly rate: number;
}

const frameAt = (audio: Uint8Array, at: number): Frame | undefined => {
  const b1 = audio[at + 1] ?? 0;
  const b2 = audio[at + 2] ?? 0;
  if (audio[at] !== 0xff || (b1 & 0xe0) !== 0xe0) {
    return undefined;
  }
  const version = (b1 >> 3) & 0b11;
  const layer = (b1 >> 1) & 0b11;
  // Layer III only (bits 01): what Edge sends, and the one whose sample count is used below.
  if (version === 1 || layer !== 1) {
    return undefined;
  }
  const kbps = BITRATES[version === 3 ? "v1" : "v2"][(b2 >> 4) & 0xf] ?? 0;
  const rate = SAMPLE_RATES.get(version)?.[(b2 >> 2) & 0b11];
  if (kbps === 0 || rate === undefined) {
    return undefined;
  }
  const samples = version === 3 ? 1152 : 576;
  const padding = (b2 >> 1) & 1;
  const length = Math.floor(((samples / 8) * kbps * 1000) / rate) + padding;
  return { length, rate, samples };
};

/** Where a Xing or Info tag starts after the frame header: past the side information. */
const TAG_OFFSETS = [13, 21, 36] as const;

/** A Xing or Info frame describes the stream and holds no sound; players skip it. */
const isInfoFrame = (audio: Uint8Array, at: number) =>
  TAG_OFFSETS.some((offset) => {
    const tag = Buffer.from(
      audio.subarray(at + offset, at + offset + 4)
    ).toString("latin1");
    return tag === "Xing" || tag === "Info";
  });

/** Seconds of sound in an MP3 stream, or undefined when no frame is found. */
export const mp3Duration = (audio: Uint8Array): number | undefined => {
  let at = 0;
  // An ID3v2 tag in front: 10 bytes of header, then its syncsafe size.
  if (audio[0] === 0x49 && audio[1] === 0x44 && audio[2] === 0x33) {
    const size =
      ((audio[6] ?? 0) << 21) |
      ((audio[7] ?? 0) << 14) |
      ((audio[8] ?? 0) << 7) |
      (audio[9] ?? 0);
    at = 10 + size;
  }
  let samples = 0;
  let rate = 0;
  let first = true;
  while (at + 4 <= audio.length) {
    const frame = frameAt(audio, at);
    if (frame === undefined) {
      at += 1;
      continue;
    }
    // A frame cut short at the end plays as nothing.
    if (at + frame.length > audio.length) {
      break;
    }
    if (!(first && isInfoFrame(audio, at))) {
      samples += frame.samples;
      ({ rate } = frame);
    }
    first = false;
    at += frame.length;
  }
  return rate === 0 ? undefined : samples / rate;
};
