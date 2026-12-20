import assert from "node:assert/strict";

import { Effect } from "effect";
import { TranscriptionFailed } from "iii-effect-adapters/transcription-session";
import { test } from "vitest";

import { openOpus } from "../src/opus.ts";

type Rate = 16_000 | 24_000;

// Synthetic sine packets encoded with FFmpeg's libopus encoder.
const monoPacket = Uint8Array.from(
  Buffer.from(
    "eIGnXWyemawAAAgK4FrVEZxEMRUFez3mfhy4+Q1ZWV8h0Lo6pY51ODwaGB+5+vFq2fXVcJFPCzga/phDsLVDqvBZa+L0NQ4NAGXEDRLh4XJsQY0ykTiyyEiUgOWl6gQ=",
    "base64"
  )
);
const stereoPacket = Uint8Array.from(
  Buffer.from(
    "/H9SY6VdVTujluxK9PCjETMkRH5rhCOCRJLvnglh2B/pz7yP1V4eHmyWl10VR4HCCgxXuFCklb2N4JyE50d9hPU7iC7TKiHJfSNKRmkiC+ni+J0d6/v/64YRuRnCzEQhRpbP0Itih68WR4dZkWKotHAplKnF2Wyg8gVtez/3iACbGrsfeqp6JhUbIJqHIYHXpk28ygP/xqf8fwspdW/cgvqggAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA2Q8U1812tWwQZmdqIc+hEOfQ3VPlXqkSq+K/zI6lQP0g41HIdKI4VQ3oBIMJyvl/J8LQNHQCim5CN/umKG3m2KjGC3lSglsd3N2EKtyctA84+xbySnrV72mSc8R6vqp9+Cga9anW8UPJB4ascY8w9HiR1YFG8XUZmaJn3hz0=",
    "base64"
  )
);

const runDecode = async (rate: Rate, packet: Uint8Array) =>
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* runPacket() {
        const decode = yield* openOpus(rate);
        return yield* Effect.result(decode(packet));
      })
    )
  );

test("decodes a synthetic mono Opus packet to PCM16LE at 16 kHz", async () => {
  const result = await runDecode(16_000, monoPacket);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.byteLength, 640);

  const pcm = new DataView(
    result.success.buffer,
    result.success.byteOffset,
    result.success.byteLength
  );
  const samples = Array.from(
    { length: result.success.byteLength / 2 },
    (_, index) => pcm.getInt16(index * 2, true)
  );
  assert.ok(samples.some((sample) => sample < 0));
  assert.ok(samples.some((sample) => sample > 0));
});

test("decodes a synthetic mono Opus packet to PCM16LE at 24 kHz", async () => {
  const result = await runDecode(24_000, monoPacket);
  assert.ok(result._tag === "Success");
  assert.equal(result.success.byteLength, 960);
});

test("rejects empty, malformed, oversized, and stereo packets as invalid audio", async () => {
  const results = await Promise.all(
    [
      new Uint8Array(),
      Uint8Array.of(0x7a),
      new Uint8Array(1276),
      stereoPacket,
    ].map(async (packet) => await runDecode(16_000, packet))
  );
  for (const result of results) {
    assert.ok(result._tag === "Failure");
    assert.ok(result.failure instanceof TranscriptionFailed);
    assert.equal(result.failure.reason, "invalid_audio");
  }
});
