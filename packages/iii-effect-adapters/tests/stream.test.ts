// toIIIStream and fromIIIStream without an engine: an InputStream reads its source in memory, so
// values round-trip, cross serve and call on the stand-in worker, and the line framing is tested.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Effect, Exit, Layer, Option, Schema, Stream } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve } from "iii-effect";
import { InputStream } from "iii-sdk";

import { fromIIIStream, IIIStream, toIIIStream } from "../src/stream.ts";
import { testWorker } from "./support/test-worker.ts";
import { untilAsync } from "./support/wait.ts";

const Reading = Schema.Struct({
  at: Schema.Date,
  label: Schema.String,
  value: Schema.Finite,
});
const options = { schema: Reading };

const readings = Array.from({ length: 250 }, (_, index) => ({
  at: new Date(Date.UTC(2026, 0, 1, 0, 0, index)),
  label: index % 7 === 0 ? `line\nbreak ü ${index}` : `r-${index}`,
  value: index / 4,
}));

const failureOf = <A, E>(exit: Exit.Exit<A, E>): E => {
  assert.ok(Exit.isFailure(exit));
  const failure = Cause.findErrorOption(exit.cause);
  assert.ok(Option.isSome(failure));
  return failure.value;
};

const encoder = new TextEncoder();

const numbers = (chunks: readonly (string | Uint8Array)[]) =>
  fromIIIStream(InputStream.from(chunks), { schema: Schema.Finite });

await test("typed values round-trip, dates and newlines in strings included", async () => {
  const back = await Effect.runPromise(
    Effect.gen(function* roundTrip() {
      const input = yield* toIIIStream(Stream.fromIterable(readings), options);
      return yield* Stream.runCollect(fromIIIStream(input, options));
    })
  );
  assert.deepEqual(back, readings);
  assert.ok(back[0]?.at instanceof Date);
});

const produce = defineFunction({
  description: "Returns a stream of readings.",
  id: "test::produce",
  input: Schema.Struct({ count: Schema.Int }),
  output: Schema.Struct({ readings: IIIStream }),
});

const total = defineFunction({
  description: "Sums the readings of a stream in its payload.",
  id: "test::total",
  input: Schema.Struct({ readings: IIIStream }),
  output: Schema.Struct({ count: Schema.Int, sum: Schema.Finite }),
});

const events: WideEvent[] = [];

const functions = serve(
  implement(produce, ({ count }) =>
    toIIIStream(Stream.fromIterable(readings.slice(0, count)), options).pipe(
      Effect.map((stream) => ({ readings: stream }))
    )
  ),
  implement(total, (input) =>
    fromIIIStream(input.readings, options).pipe(
      Stream.runFold(
        () => ({ count: 0, sum: 0 }),
        (acc, reading) => ({
          count: acc.count + 1,
          sum: acc.sum + reading.value,
        })
      ),
      Effect.orDie
    )
  )
).pipe(
  Layer.provideMerge(
    testWorker({
      onEvent: (event) => {
        events.push(event);
      },
    })
  )
);

await test("a stream crosses serve and call as a result and as a payload", async () => {
  const outcome = await Effect.runPromise(
    Effect.gen(function* acrossCalls() {
      const { readings: stream } = yield* call(produce, { count: 100 });
      const received = yield* Stream.runCollect(fromIIIStream(stream, options));
      const sent = yield* toIIIStream(
        Stream.fromIterable(readings.slice(0, 100)),
        options
      );
      return { received, summed: yield* call(total, { readings: sent }) };
    }).pipe(Effect.provide(functions))
  );
  assert.deepEqual(outcome.received, readings.slice(0, 100));
  assert.deepEqual(outcome.summed, { count: 100, sum: 1237.5 });
  // The invocations' wide events carry neither the payload nor the stream object.
  const summing = events.find((event) => event.action === "test::total");
  assert.equal(summing?.outcome, "success");
  const shown = JSON.stringify(events);
  assert.ok(!shown.includes("r-1"), shown);
  assert.ok(!shown.includes("readings"), shown);
});

await test("a reader that stops early interrupts the writer", async () => {
  const seen = { finalized: false, pulled: 0 };
  const taken = await Effect.runPromise(
    Effect.gen(function* takeTen() {
      const source = Stream.iterate(1, (n) => n + 1).pipe(
        Stream.rechunk(1),
        Stream.tap(() =>
          Effect.sync(() => {
            seen.pulled += 1;
          })
        ),
        Stream.ensuring(
          Effect.sync(() => {
            seen.finalized = true;
          })
        )
      );
      const input = yield* toIIIStream(source, { schema: Schema.Finite });
      return yield* Stream.runCollect(
        fromIIIStream(input, { schema: Schema.Finite }).pipe(Stream.take(10))
      );
    })
  );
  assert.deepEqual(taken, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  // The writer is interrupted on its own fiber, after the reader has its ten.
  await untilAsync(
    "the writer's finalizer",
    () => seen.finalized,
    () => seen
  );
  assert.ok(seen.pulled < 100, `pulled ${seen.pulled}`);
});

await test("a failing writer fails the reader with StreamFailed", async () => {
  const exit = await Effect.runPromiseExit(
    Effect.gen(function* failing() {
      const source = Stream.concat(
        Stream.make(1, 2),
        Stream.fail("writer gave up")
      );
      const input = yield* toIIIStream(source, { schema: Schema.Finite });
      return yield* Stream.runCollect(
        fromIIIStream(input, { schema: Schema.Finite })
      );
    })
  );
  assert.equal(failureOf(exit)._tag, "StreamFailed");
});

await test("lines split across chunks, inside a character, decode whole", async () => {
  const text = `${JSON.stringify("grüße ✓")}\n${JSON.stringify("🙂")}\n42\n`;
  const bytes = encoder.encode(text);
  // One byte per chunk splits every line and every multi-byte character.
  const chunks = Array.from(bytes, (byte) => Uint8Array.of(byte));
  const back = await Effect.runPromise(
    Stream.runCollect(
      fromIIIStream(InputStream.from(chunks), {
        schema: Schema.Union([Schema.String, Schema.Finite]),
      })
    )
  );
  assert.deepEqual(back, ["grüße ✓", "🙂", 42]);
});

await test("an empty stream is no values; a last line needs no newline", async () => {
  assert.deepEqual(await Effect.runPromise(Stream.runCollect(numbers([]))), []);
  assert.deepEqual(
    await Effect.runPromise(Stream.runCollect(numbers(["1\n2\r\n", "\n3"]))),
    [1, 2, 3]
  );
});

await test("an iii stream read a second time fails instead of ending empty", async () => {
  const input = InputStream.from(["1\n2\n"]);
  const values = fromIIIStream(input, { schema: Schema.Finite });
  assert.deepEqual(await Effect.runPromise(Stream.runCollect(values)), [1, 2]);
  const again = failureOf(
    await Effect.runPromiseExit(Stream.runCollect(values))
  );
  assert.equal(again.code, "STREAM_IN_USE");
  const other = failureOf(
    await Effect.runPromiseExit(
      Stream.runCollect(fromIIIStream(input, { schema: Schema.Finite }))
    )
  );
  assert.equal(other.code, "STREAM_IN_USE");
});

await test("a line that does not decode fails with invalid_value after the ones before", async () => {
  const seen: number[] = [];
  const exit = await Effect.runPromiseExit(
    numbers(["1\n2\n", "{oops\n4\n"]).pipe(
      Stream.runForEach((value) =>
        Effect.sync(() => {
          seen.push(value);
        })
      )
    )
  );
  const error = failureOf(exit);
  assert.equal(error.code, "invalid_value");
  assert.deepEqual(seen, [1, 2]);
  const wrongType = failureOf(
    await Effect.runPromiseExit(Stream.runCollect(numbers(['"two"\n'])))
  );
  assert.equal(wrongType.code, "invalid_value");
});
