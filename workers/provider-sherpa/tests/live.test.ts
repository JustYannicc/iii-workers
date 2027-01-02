import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { setTimeout } from "node:timers/promises";

import { Deferred, Duration, Effect, Layer, Schema, Stream } from "effect";
import type { WideEvent } from "evlog";
import { call } from "iii-effect";
import { InputStream, OutputStream } from "iii-sdk";
import { test } from "vitest";

import { follow, SherpaFailed } from "../src/contracts.ts";
import { Engine } from "../src/engine.ts";
import { growing } from "../src/growing.ts";
import type { Reading } from "../src/growing.ts";
import { followFor } from "../src/live.ts";
import {
  eventOf,
  installKitten,
  installParakeet,
  KITTEN,
  modelFolder,
  PARAKEET,
  run,
} from "./harness.ts";
import type { EngineCall } from "./harness.ts";

/** Ten samples a second, so that a second of sound is twenty bytes. */
const rate = 10;
const second = (value: number) => Buffer.alloc(20, value);
/** A reading; `starts` are when its words begin, at the start of the open sound if not said. */
const reading = (
  text: string,
  settled = "",
  settledSamples = 0,
  starts: readonly number[] = []
): typeof Reading.Type => ({
  settled,
  settled_samples: settledSamples,
  text,
  transcription_ms: 5,
  words: text
    .split(" ")
    .filter(Boolean)
    .map((word, at) => ({ start_secs: starts[at] ?? 0, text: word })),
});

/** Follows `pieces` with these readings, one after the other. */
const followed = async (
  pieces: Stream.Stream<Uint8Array>,
  readings: readonly (typeof Reading.Type)[],
  seconds = 1
) => {
  const read: number[][] = [];
  const told: string[] = [];
  const heard = await Effect.runPromise(
    growing(pieces, {
      rate,
      read: (pcm) =>
        Effect.sync(() => {
          read.push([...new Set(pcm)]);
          const next = readings[read.length - 1];
          assert.ok(next, "one reading more than expected");
          return next;
        }),
      seconds,
      settle: () => Effect.void,
      tell: (text) => Effect.sync(() => told.push(text)),
    })
  );
  return { heard, read, told };
};

/** Pieces that arrive one by one, as speech does. */
const spoken = (...pieces: Uint8Array[]) =>
  Stream.fromIterable(pieces).pipe(
    Stream.rechunk(1),
    Stream.tap(() => Effect.sleep("5 millis"))
  );

test("each reading replaces the words before it, also when it changes them, and the last one is the answer", async () => {
  const { heard, read, told } = await followed(
    spoken(second(1), second(2), second(3), Buffer.alloc(4, 4)),
    [
      reading("Halb 91."),
      reading("Halb neun beim Zahnarten."),
      reading("Halb neun beim Zahnarzt."),
      reading("Halb neun beim Zahnarzt in Köln."),
    ]
  );
  assert.deepEqual(read, [[1], [1, 2], [1, 2, 3], [1, 2, 3, 4]]);
  assert.deepEqual(told, [
    "Halb 91",
    "Halb neun beim Zahnarten",
    "Halb neun beim Zahnarzt",
  ]);
  assert.equal(heard.text, "Halb neun beim Zahnarzt in Köln.");
  assert.equal(heard.seconds, 3.2);
});

test("a settled piece is not read again and its words stay, once", async () => {
  const { heard, read, told } = await followed(
    spoken(second(1), second(2), second(3)),
    [reading("One."), reading("Two.", "One.", 10), reading("Two and three.")]
  );
  assert.deepEqual(read, [[1], [1, 2], [2, 3]]);
  assert.deepEqual(told, ["One", "One. Two", "One. Two and three"]);
  // Nothing came after the last reading, so there is no fourth.
  assert.equal(heard.text, "One. Two and three.");
});

const four = [second(1), second(2), second(3), second(4)] as const;

test("a word that two readings heard stays when a pause makes the model read nothing", async () => {
  const { heard, read, told } = await followed(spoken(...four, second(5)), [
    reading("Please."),
    reading("Please."),
    reading(""),
    reading(""),
    reading("Please check whether."),
  ]);
  // The whole sound stays open, so the last reading has the word too.
  assert.deepEqual(read.at(-1), [1, 2, 3, 4, 5]);
  assert.deepEqual(told, ["Please", "Please check whether"]);
  assert.equal(heard.text, "Please check whether.");
  const ended = await followed(spoken(...four), [
    reading("Please."),
    reading("Please."),
    reading(""),
    reading(""),
  ]);
  assert.equal(ended.heard.text, "Please.");
});

test("a word heard once may be noise: it is not the answer, but its sound is read to the end", async () => {
  const { heard, read } = await followed(spoken(...four), [
    reading("Yeah."),
    reading(""),
    reading(""),
    reading(""),
  ]);
  assert.equal(heard.text, "");
  assert.deepEqual(read.at(-1), [1, 2, 3, 4]);
});

test.each([
  [
    "after the cut, when the closed piece has its text",
    [
      reading("One. Please.", "", 0, [0, 1.6]),
      reading("One. Please.", "", 0, [0, 1.6]),
      reading("", "One.", 15),
      reading(""),
    ],
    "One. Please.",
  ],
  [
    "before the cut, when the closed piece reads as nothing",
    [
      reading("Please.", "", 0, [0.5]),
      reading("Please.", "", 0, [0.5]),
      reading("Check it.", "", 15),
      reading("Check it now."),
    ],
    "Please. Check it now.",
  ],
  [
    "on both sides of the cut",
    [
      reading("Yes. Please.", "", 0, [0.5, 1.6]),
      reading("Yes. Please.", "", 0, [0.5, 1.6]),
      reading("", "", 15),
      reading(""),
    ],
    "Yes. Please.",
  ],
  [
    "once, when the closed piece has it",
    [
      reading("One two.", "", 0, [0, 0.4]),
      reading("One two.", "", 0, [0, 0.4]),
      reading("", "One two.", 15),
      reading(""),
    ],
    "One two.",
  ],
] as const)("a word stays %s", async (_where, readings, text) => {
  const { heard } = await followed(spoken(...four), readings);
  assert.equal(heard.text, text);
});

/** "Please." is told to begin at `starts`, the cut is at 1.5 s, and neither side of it has the word. */
const cutAfter = async (starts: number) =>
  await followed(spoken(...four, second(5)), [
    reading("One. Please.", "", 0, [0, starts]),
    reading("", "One.", 15),
    reading(""),
    reading(""),
    reading("Please check it."),
  ]);

test("a word that began just before the cut may be behind it: its sound is read again", async () => {
  const near = await cutAfter(1.3);
  assert.deepEqual(near.read.at(-1), [2, 3, 4, 5]);
  assert.equal(near.heard.text, "One. Please check it.");
  // Nor is it said twice when neither side had it, and it was settled from the readings before.
  const twice = await followed(spoken(...four, second(5)), [
    reading("Please.", "", 0, [1.3]),
    reading("Please.", "", 0, [1.3]),
    reading("", "", 15),
    reading(""),
    reading("Check it."),
  ]);
  assert.deepEqual(twice.read.at(-1), [3, 4, 5]);
  assert.equal(twice.heard.text, "Please. Check it.");
  // One that began long before was read whole in the closed piece.
  const far = await cutAfter(0.5);
  assert.deepEqual(far.read.at(-1), [3, 4, 5]);
});

test("a word that stays after the cut keeps its sound, so what follows is read with it", async () => {
  const { heard, read } = await followed(spoken(...four, second(5)), [
    reading("One. Please.", "", 0, [0, 1.6]),
    reading("One. Please.", "", 0, [0, 1.6]),
    reading("", "One.", 15),
    reading(""),
    reading("Please check it."),
  ]);
  assert.deepEqual(read.at(-1), [2, 3, 4, 5]);
  assert.equal(heard.text, "One. Please check it.");
});

test("sound that never had a word is not read again, but for its last two seconds", async () => {
  const { read } = await followed(spoken(...four, second(5)), [
    reading(""),
    reading(""),
    reading(""),
    reading(""),
    reading("Yes."),
  ]);
  assert.deepEqual(read, [[1], [1, 2], [1, 2, 3], [2, 3, 4], [3, 4, 5]]);
});

test("silence tells nothing and ends as empty text; no sound at all reads nothing", async () => {
  const quiet = await followed(spoken(second(0), second(0)), [
    reading(""),
    reading(""),
  ]);
  assert.deepEqual(quiet.told, []);
  assert.equal(quiet.heard.text, "");
  const nothing = await followed(Stream.empty, []);
  assert.deepEqual(nothing.heard, {
    readings: 0,
    seconds: 0,
    text: "",
    transcriptionMs: 0,
  });
});

test("a short word is read at its end, and half a sample waits for its other half", async () => {
  const { heard, read } = await followed(
    spoken(Buffer.alloc(3, 1), Buffer.alloc(3, 1)),
    [reading("Nein.")]
  );
  assert.deepEqual(read, [[1]]);
  assert.equal(heard.text, "Nein.");
  assert.equal(heard.seconds, 0.3);
});

test("what is said during a slow reading goes into the next one, together", async () => {
  const program = Effect.gen(function* slowReader() {
    const reached = yield* Deferred.make<true>();
    const lengths: number[] = [];
    const pieces = Stream.make(second(1), second(2), second(3), second(4)).pipe(
      Stream.rechunk(1),
      Stream.concat(Stream.fromEffectDrain(Deferred.succeed(reached, true)))
    );
    yield* growing(pieces, {
      rate,
      read: (pcm) =>
        // The first reading goes on until all was said.
        Deferred.await(reached).pipe(
          Effect.map(() => {
            lengths.push(pcm.length);
            return reading("x");
          })
        ),
      seconds: 1,
      settle: () => Effect.void,
      tell: () => Effect.void,
    });
    return lengths;
  });
  const lengths = await Effect.runPromise(program);
  assert.equal(lengths.at(-1), 80);
  assert.ok(lengths.length <= 2, String(lengths));
});

// A second of sound, then a microphone that is gone.
const broken = async function* broken() {
  yield Buffer.alloc(32_000);
  await Promise.resolve();
  throw new Error("the microphone is gone");
};

test("sound that breaks off stops the reading under way, and nothing more is read", async () => {
  const program = Effect.gen(function* brokenDuringReading() {
    const underWay = yield* Deferred.make<true>();
    let started = 0;
    let stopped = 0;
    const result = yield* growing(
      Stream.make(second(1), second(2)).pipe(
        Stream.rechunk(1),
        Stream.concat(
          Stream.fromEffect(
            Deferred.await(underWay).pipe(
              Effect.andThen(Effect.fail("gone" as const))
            )
          )
        )
      ),
      {
        rate,
        // A reading that would go on for ever.
        read: () =>
          Effect.suspend(() => {
            started += 1;
            return Deferred.succeed(underWay, true).pipe(
              Effect.andThen(Effect.never),
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  stopped += 1;
                })
              )
            );
          }),
        seconds: 1,
        settle: () => Effect.void,
        tell: () => Effect.void,
      }
    ).pipe(Effect.flip);
    return { result, started, stopped };
  });
  assert.deepEqual(await Effect.runPromise(program), {
    result: "gone",
    started: 1,
    stopped: 1,
  });
});

test("a failure says which text was settled, and up to when", async () => {
  const told: unknown[] = [];
  let readings = 0;
  const failure = await Effect.runPromise(
    growing(spoken(second(1), second(2), second(3)), {
      rate,
      read: () =>
        Effect.suspend(() => {
          readings += 1;
          return readings === 3
            ? Effect.fail("engine" as const)
            : Effect.succeed(
                readings === 1 ? reading("One.") : reading("Two.", "One.", 10)
              );
        }),
      seconds: 1,
      settle: (text, until) => Effect.sync(() => told.push({ text, until })),
      tell: () => Effect.void,
    }).pipe(Effect.flip)
  );
  assert.equal(failure, "engine");
  assert.deepEqual(told, [{ text: "One.", until: 1 }]);
});

interface Partial {
  readonly text: string;
}

/** The write end voice hands over: what was sent to it, and whether it was ended. */
const partialsTo = () => {
  const sent: Partial[] = [];
  const first = Promise.withResolvers<Partial>();
  const seen = { closed: false, first: first.promise, sent };
  const sink = new WritableStream<Uint8Array>({
    close: () => {
      seen.closed = true;
    },
  });
  // A local OutputStream drops messages, so they are kept here.
  const partials = Object.assign(OutputStream.to(sink), {
    send: async (message: Partial) => {
      sent.push(message);
      first.resolve(message);
      await first.promise;
    },
  });
  return { partials, seen };
};

test("the sound becomes the answer, its words stay out of the wide event, and the partials end", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installParakeet(folder);
  const calls: EngineCall[] = [];
  const events: WideEvent[] = [];
  const { partials, seen } = partialsTo();
  // Half a second, then the rest once the first words are there.
  const sentence = async function* sentence() {
    yield Buffer.alloc(16_000);
    await seen.first;
    yield Buffer.alloc(8000);
  };
  // As the router sends it.
  const result = await run(
    call(follow, {
      audio: InputStream.from(Readable.from(sentence())),
      language: null,
      model: null,
      partials,
      sample_rate: 16_000,
      terms: ["Flinkwart"],
    }),
    { calls, catalog: [KITTEN, PARAKEET], events, folder }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.deepEqual(result.success, {
    duration_secs: 0.75,
    model: PARAKEET.id,
    text: "24000 bytes.",
  });
  assert.deepEqual(
    calls.map(({ args }) => args.terms),
    [["Flinkwart"], ["Flinkwart"]]
  );
  assert.equal(calls.at(-1)?.op, "follow");
  assert.equal(calls.at(-1)?.args.rate, 16_000);
  assert.equal(seen.closed, true);
  assert.deepEqual(seen.sent, [{ text: "16000 bytes" }]);
  const event = JSON.stringify(eventOf(events, follow.id));
  assert.match(event, /"characters":12/u);
  assert.doesNotMatch(event, /24000 bytes|Flinkwart/u);
});

test("sound that breaks off has no text, a voice cannot listen, and both end the partials", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installKitten(folder);
  installParakeet(folder);
  const refused = async (
    model: string,
    audio: InputStream,
    sampleRate = 16_000
  ) => {
    const { partials, seen } = partialsTo();
    const result = await run(
      call(follow, { audio, model, partials, sample_rate: sampleRate }),
      {
        catalog: [KITTEN, PARAKEET],
        folder,
      }
    );
    assert.ok(result._tag === "Failure");
    assert.equal(seen.closed, true);
    return Schema.decodeUnknownSync(Schema.Struct({ reason: Schema.String }))(
      result.failure
    ).reason;
  };
  assert.equal(
    await refused(PARAKEET.id, InputStream.from(Readable.from(broken()))),
    "audio_stopped"
  );
  assert.equal(
    await refused(KITTEN.id, InputStream.from(Readable.from([]))),
    "unknown_model"
  );
  assert.equal(
    await refused(PARAKEET.id, InputStream.from(Readable.from([])), 4000),
    "invalid_audio"
  );
});

/** Two readings that settle "One.", then `third`. */
const settling = (third: Effect.Effect<unknown, SherpaFailed>) => {
  let readings = 0;
  return Layer.succeed(Engine, {
    run: () =>
      Effect.suspend(() => {
        readings += 1;
        if (readings > 2) {
          return third;
        }
        return Effect.succeed(
          readings === 1 ? reading("One.") : reading("Two.", "One.", 8000)
        );
      }),
  });
};
// Half a second at a time, and no end.
const endless = async function* endless() {
  while (true) {
    yield Buffer.alloc(16_000);
    // oxlint-disable-next-line no-await-in-loop -- sound comes one piece after another.
    await setTimeout(5);
  }
};

test.each([
  [
    "a failure",
    Effect.fail(
      new SherpaFailed({
        message: "The engine stopped",
        model: null,
        reason: "engine_unavailable",
      })
    ),
    Duration.minutes(1),
    "provider/upstream_transient: The engine stopped; the last partial is the text of the first 0.5 seconds",
  ],
  [
    "sound that goes on for too long",
    Effect.never,
    Duration.seconds(1),
    "The sound went on for more than 1s; the last partial is the text of the first 0.5 seconds",
  ],
] as const)(
  "%s hands over what was settled, last, and says up to when",
  async (_what, third, longest, message) => {
    const folder = await mkdtemp(path.join(tmpdir(), "provider-sherpa-"));
    try {
      installParakeet(folder);
      const { partials, seen } = partialsTo();
      const result = await run(
        call(follow, {
          audio: InputStream.from(Readable.from(endless())),
          partials,
        }),
        {
          catalog: [KITTEN, PARAKEET],
          engine: settling(third),
          folder,
          follow: followFor(longest),
        }
      );
      assert.ok(result._tag === "Failure");
      assert.equal(
        Schema.decodeUnknownSync(Schema.Struct({ message: Schema.String }))(
          result.failure
        ).message,
        message
      );
      assert.deepEqual(seen.sent.at(-1), { text: "One." });
      assert.equal(seen.closed, true);
    } finally {
      await rm(folder, { force: true, recursive: true });
    }
  }
);

test("a reader that never takes a word does not hold the answer back", async ({
  onTestFinished,
}) => {
  const folder = modelFolder(onTestFinished);
  installParakeet(folder);
  const { partials } = partialsTo();
  const stuck = Object.assign(partials, {
    send: async () => await Promise.withResolvers<never>().promise,
  });
  const result = await run(
    call(follow, {
      audio: InputStream.from(
        Readable.from([Buffer.alloc(16_000), Buffer.alloc(16_000)])
      ),
      partials: stuck,
    }),
    { catalog: [KITTEN, PARAKEET], folder }
  );
  assert.ok(result._tag === "Success", JSON.stringify(result));
  assert.equal(result.success.duration_secs, 1);
});
