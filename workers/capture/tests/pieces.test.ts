import assert from "node:assert/strict";

import { test } from "vitest";

import { pieces } from "../src/pieces.ts";
import { validAudio } from "../src/validation.ts";
import { pcmOf, wav } from "../src/wav.ts";

const RATE = 8000;

/** `seconds` of steady noise, silent during `quiet`. */
const recording = (seconds: number, quiet: readonly number[], channels = 1) => {
  const samples = Buffer.alloc(seconds * RATE * 2 * channels);
  for (let at = 0; at < samples.length; at += 2) {
    const second = Math.floor(at / (RATE * 2 * channels));
    samples.writeInt16LE(
      quiet.includes(second) ? 0 : 4000 + ((at / 2) % 100),
      at
    );
  }
  return { frame: 2 * channels, rate: RATE, samples };
};

test.each([1, 2])(
  "a long recording of %i channels is cut where it is quiet, and its pieces are playable and whole",
  async (channels) => {
    const pcm = recording(70, [24, 50], channels);
    const files = [...pieces(pcm, 30 * RATE * pcm.frame + 44)];
    assert.equal(files.length, 3);
    const playable = await Promise.all(files.map(validAudio));
    assert.deepEqual(playable, [true, true, true]);
    const parts = files.map((file) => pcmOf(file)?.samples ?? Buffer.alloc(0));
    assert.ok(Buffer.concat(parts).equals(pcm.samples));
    let seconds = 0;
    const cuts = parts.slice(0, 2).map((part) => {
      seconds += part.length / (RATE * pcm.frame);
      return Math.floor(seconds);
    });
    assert.deepEqual(cuts, [24, 50]);
  }
);

test("a short recording stays one piece, and metadata before the samples is skipped", () => {
  const pcm = recording(2, []);
  const plain = wav(pcm, 0, pcm.samples.length);
  assert.equal([...pieces(pcm, plain.length)].length, 1);
  const note = Buffer.concat([Buffer.from("LIST\u0003\0\0\0abc\0", "latin1")]);
  const tagged = Buffer.concat([
    plain.subarray(0, 12),
    note,
    plain.subarray(12),
  ]);
  assert.deepEqual(pcmOf(tagged)?.samples, pcm.samples);
  assert.equal(pcmOf(Buffer.from("RIFF\0\0\0\0WAVE")), undefined);
});
