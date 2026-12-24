// Voice takes one short file per call, while a recording can run for hours. A long recording goes
// to it in pieces, each a WAV of its own, cut at the quietest moment near its end so that a word
// is rarely split.
import { wav } from "./wav.ts";
import type { Pcm } from "./wav.ts";

const CUT_SECONDS = 10;
const QUIET_SECONDS = 0.2;

/** How loud `samples` are, as the sum of their squares. */
const energy = (samples: Buffer) => {
  let sum = 0;
  for (let at = 0; at + 1 < samples.length; at += 2) {
    sum += samples.readInt16LE(at) ** 2;
  }
  return sum;
};

const quietest = (pcm: Pcm, end: number) => {
  const window = Math.floor(QUIET_SECONDS * pcm.rate) * pcm.frame;
  let best = end;
  let least = Number.POSITIVE_INFINITY;
  for (
    let at = end - CUT_SECONDS * pcm.rate * pcm.frame;
    at + window <= end;
    at += window
  ) {
    const loud = energy(pcm.samples.subarray(at, at + window));
    if (loud < least) {
      least = loud;
      best = at + Math.floor(window / pcm.frame / 2) * pcm.frame;
    }
  }
  return best;
};

/**
 * `pcm` as WAV files of at most `maxBytes`, in order and without gaps.
 * @yields {Buffer} The next file, made only when it is asked for.
 */
export const pieces = function* pieces(
  pcm: Pcm,
  maxBytes: number
): Generator<Buffer, void> {
  const longest = Math.floor((maxBytes - 44) / pcm.frame) * pcm.frame;
  let start = 0;
  while (pcm.samples.length - start > longest) {
    const end = quietest(pcm, start + longest);
    yield wav(pcm, start, end);
    start = end;
  }
  yield wav(pcm, start, pcm.samples.length);
};
