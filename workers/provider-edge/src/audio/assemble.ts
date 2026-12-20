// The turns of one request as one file: MP3 turns end to end, Opus turns' packets in one Ogg
// stream. Each turn's start in the whole is read from the audio before it, so its word times move
// with it, and the duration is the audio's own.
import { randomInt } from "node:crypto";

import { mp3Duration } from "./mp3.ts";
import { packetSamples, preSkipOf, writeOggOpus } from "./ogg.ts";
import { readWebmOpus } from "./webm.ts";

export interface Assembled {
  readonly audio: Uint8Array;
  readonly mime: string;
  readonly durationSecs: number;
  /** Seconds into the whole where each turn starts. */
  readonly starts: readonly number[];
}

const concat = (parts: readonly Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};

/** Throws when a turn's audio is not what its format says (an `Error` naming what). */
export const assembleMp3 = (turns: readonly Uint8Array[]): Assembled => {
  const starts: number[] = [];
  let elapsed = 0;
  for (const turn of turns) {
    starts.push(elapsed);
    const seconds = mp3Duration(turn);
    if (seconds === undefined) {
      throw new Error("audio with no MP3 frame in it");
    }
    elapsed += seconds;
  }
  return {
    audio: concat(turns),
    durationSecs: elapsed,
    mime: "audio/mpeg",
    starts,
  };
};

const OPUS_RATE = 48_000;

export const assembleOpus = (turns: readonly Uint8Array[]): Assembled => {
  const streams = turns.map((turn) => readWebmOpus(turn));
  const [first] = streams;
  if (first === undefined) {
    throw new Error("no audio");
  }
  const firstSkip = preSkipOf(first.head);
  const starts: number[] = [];
  let samples = 0;
  for (const [index, stream] of streams.entries()) {
    // A later turn's own pre-skip plays, as the warm-up of its encoder.
    starts.push(
      index === 0
        ? 0
        : (samples + preSkipOf(stream.head) - firstSkip) / OPUS_RATE
    );
    samples += stream.packets.reduce(
      (sum, packet) => sum + packetSamples(packet),
      0
    );
  }
  const packets = streams.flatMap((stream) => stream.packets);
  return {
    audio: writeOggOpus(first.head, packets, randomInt(1, 2 ** 31)),
    durationSecs: Math.max(0, samples - firstSkip) / OPUS_RATE,
    mime: "audio/ogg; codecs=opus",
    starts,
  };
};
