import assert from "node:assert/strict";

import { Effect, Fiber, Stream } from "effect";
import { Base64 } from "effect/encoding";
import { TestClock } from "effect/testing";
import { test } from "vitest";

import { nemoSessionUpdate, nemoTail } from "../src/nemo-transcription.ts";
import {
  runSession,
  TranscriptionFailed,
} from "../src/transcription-session.ts";
import type { Recognizer, Update } from "../src/transcription-session.ts";

const options = {
  format: "pcm16",
  language: "de",
  sample_rate: 16_000,
} as const;
const frame = (value: {
  kind: string;
  seq: number;
  audio_base64?: string;
}) => ({
  type: "text" as const,
  value: JSON.stringify(value),
});
const audio = (seq: number, data: Uint8Array) =>
  frame({ audio_base64: Base64.encode(data), kind: "audio", seq });
const stop = (seq: number) => frame({ kind: "stop", seq });
const first = audio(0, Uint8Array.of(1, 0, 2, 0));
const second = audio(1, Uint8Array.of(3, 0, 4, 0));
const unexpected = () => Effect.die(new Error("unexpected operation"));

const session = (recognizer: Recognizer, packets: ReturnType<typeof frame>[]) =>
  runSession(
    options,
    {
      clean: (text) => Effect.succeed(text),
      open: () => Effect.succeed(recognizer),
    },
    Stream.fromIterable(packets),
    () => Effect.void
  );

test("stable samples leave the tail even in the middle of a packet", async () => {
  const updates: (typeof Update.Type)[] = [];
  const result = await Effect.runPromise(
    runSession(
      { ...options, cleanup: "brief" },
      {
        clean: (text, language, profile) => {
          assert.deepEqual(
            [text, language, profile],
            ["alpha beta", "de", "brief"]
          );
          return Effect.succeed("Alpha beta.");
        },
        open: (request) => {
          assert.deepEqual(request, options);
          return Effect.succeed({
            finish: (pcm) => {
              assert.deepEqual(pcm, Uint8Array.of(2, 0, 3, 0, 4, 0));
              return Effect.succeed("beta");
            },
            push: (pcm) =>
              Effect.succeed(
                pcm[0] === 1 ? { text: "alpha ", through: 1 } : { text: "bet" }
              ),
          });
        },
      },
      Stream.make(first, second, stop(2)),
      (update) =>
        Effect.sync(() => {
          updates.push(update);
        })
    )
  );
  assert.deepEqual(result, { samples: 4, segments: 2 });
  assert.deepEqual(updates, [
    { kind: "final", segment: 0, text: "alpha " },
    { kind: "partial", segment: 1, text: "bet" },
    { kind: "final", segment: 1, text: "beta" },
    { kind: "closed", segment: 2, text: "Alpha beta." },
  ]);
});

test("complete commits skip the final model and a final-only session receives all samples", async () => {
  assert.deepEqual(
    await Effect.runPromise(
      session(
        {
          finish: unexpected,
          push: () => Effect.succeed({ text: "done", through: 2 }),
        },
        [first, stop(1)]
      )
    ),
    { samples: 2, segments: 1 }
  );
  assert.deepEqual(
    await Effect.runPromise(
      session(
        {
          finish: (pcm) => {
            assert.deepEqual(pcm, Uint8Array.of(1, 0, 2, 0));
            return Effect.succeed("done");
          },
        },
        [first, stop(1)]
      )
    ),
    { samples: 2, segments: 1 }
  );
});

test("never finalise a truncated, out-of-order, malformed or oversized stream", async () => {
  const cases: [ReturnType<typeof frame>[], string][] = [
    [[first], "incomplete"],
    [[stop(0)], "incomplete"],
    [[second], "sequence"],
    [[first, first], "sequence"],
    [[first, stop(1), second], "sequence"],
    [[audio(0, Uint8Array.of(1))], "invalid_audio"],
    [[audio(0, new Uint8Array(6402))], "invalid_audio"],
    [
      [frame({ audio_base64: "private audio", kind: "audio", seq: 0 })],
      "invalid_audio",
    ],
    [[frame({ kind: "stop", seq: -1 })], "invalid_audio"],
    [
      [first, frame({ kind: "stop", seq: 1, audio_base64: "AQI=" })],
      "invalid_audio",
    ],
    [
      Array.from({ length: 151 }, (_, seq) => audio(seq, new Uint8Array(6400))),
      "limit",
    ],
  ];
  await Promise.all(
    cases.map(async ([packets, reason]) => {
      const error = await Effect.runPromise(
        Effect.flip(session({ finish: unexpected }, packets))
      );
      assert.equal(error.reason, reason);
      assert.doesNotMatch(JSON.stringify(error), /private audio/u);
    })
  );
});

test("reject invalid or repeated sample offsets", async () => {
  await Promise.all(
    [0, 1, 1.5, 3].map(async (through) => {
      const error = await Effect.runPromise(
        Effect.flip(
          session(
            {
              finish: unexpected,
              push: () => Effect.succeed({ through, text: "" }),
            },
            [first, second, stop(2)]
          )
        )
      );
      assert.equal(error.reason, "provider");
    })
  );
});

test("a failed output releases the session without another pass", async () => {
  let closed = false;
  const error = await Effect.runPromise(
    Effect.flip(
      runSession(
        options,
        {
          clean: unexpected,
          open: () =>
            Effect.acquireRelease(
              Effect.succeed({
                finish: unexpected,
                push: () => Effect.succeed({ text: "partial" }),
              }),
              () =>
                Effect.sync(() => {
                  closed = true;
                })
            ),
        },
        Stream.make(first, stop(1)),
        () => Effect.fail(new TranscriptionFailed({ reason: "transport" }))
      )
    )
  );
  assert.equal(error.reason, "transport");
  assert.equal(closed, true);
});

test("Opus is decoded before the live and final passes, and requires a decoder", async () => {
  const packet = Uint8Array.of(248, 255, 254);
  const samples = new Uint8Array(960);
  const request = { ...options, format: "opus", sample_rate: 24_000 } as const;
  const run = (recognizer: Recognizer) =>
    runSession(
      request,
      {
        clean: Effect.succeed,
        open: () => Effect.succeed(recognizer),
      },
      Stream.make(audio(0, packet), stop(1)),
      () => Effect.void
    );
  const missing = await Effect.runPromise(
    Effect.flip(run({ finish: unexpected }))
  );
  assert.equal(missing.reason, "invalid_audio");
  const result = await Effect.runPromise(
    run({
      decodeOpus: (bytes) => {
        assert.deepEqual(bytes, packet);
        return Effect.succeed(samples);
      },
      push: (pcm) => {
        assert.deepEqual(pcm, samples);
        return Effect.succeed(undefined);
      },
      finish: (pcm) => {
        assert.deepEqual(pcm, samples);
        return Effect.succeed("");
      },
    })
  );
  assert.equal(result.samples, 480);
});

test("NeMo receives distinct ranked phrases and refuses hints outside the budget", async () => {
  const hints = ["Two Words", "Name"];
  assert.deepEqual(await Effect.runPromise(nemoSessionUpdate(options, hints)), {
    session: {
      language: "de",
      sample_rate: 16_000,
      speech_contexts: [{ boost: 3, phrases: hints }],
    },
    type: "session.update",
  });
  await Promise.all(
    [
      Array.from({ length: 51 }, () => "x"),
      Array.from({ length: 6 }, () => "x".repeat(100)),
    ].map(async (words) => {
      const failure = await Effect.runPromise(
        Effect.flip(nemoSessionUpdate(options, words))
      );
      assert.equal(failure.reason, "limit");
    })
  );
});

test("the final upload contains only the given tail as mono PCM16 WAV", async () => {
  const pcm = Uint8Array.of(1, 0, 255, 255);
  const form = await Effect.runPromise(nemoTail(options, ["Two Words"], pcm));
  const wav = form.get("file");
  assert.ok(wav instanceof Blob);
  const bytes = Buffer.from(await wav.arrayBuffer());
  assert.equal(bytes.length, 48);
  assert.equal(bytes.toString("ascii", 0, 4), "RIFF");
  assert.equal(bytes.readUInt32LE(4), 40);
  assert.equal(bytes.readUInt16LE(22), 1);
  assert.equal(bytes.readUInt32LE(24), 16_000);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.readUInt32LE(40), pcm.length);
  assert.deepEqual(bytes.subarray(44), Buffer.from(pcm));
  assert.equal(form.get("language"), "de");
  assert.equal(
    form.get("speech_contexts"),
    JSON.stringify([{ boost: 3, phrases: ["Two Words"] }])
  );
});

test("an idle input fails without committing its unrecognised tail", async () => {
  const check = Effect.gen(function* idle() {
    const task = yield* runSession(
      options,
      {
        clean: unexpected,
        open: () => Effect.succeed({ finish: unexpected }),
      },
      Stream.concat(Stream.make(first), Stream.never),
      unexpected
    ).pipe(Effect.flip, Effect.forkChild);
    yield* TestClock.adjust("15 seconds");
    const failure = yield* Fiber.join(task);
    assert.equal(failure.reason, "timeout");
  });
  await Effect.runPromise(check.pipe(Effect.provide(TestClock.layer())));
});
