// How far a writer gets ahead of its reader through toIIIStream and fromIIIStream, with no engine:
// the source is pulled only as the reader reads, a chunk at a time, and how the writer's stream
// ends when the reader stops, is interrupted, or the writer fails. On an engine the buffers in
// between add tens of MiB of lead; live/map-stream-backpressure.ts measures that.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Exit, Fiber, Layer, Schema, Stream } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve } from "iii-effect";

import { fromIIIStream, IIIStream, toIIIStream } from "../src/stream.ts";
import { testWorker } from "./support/test-worker.ts";
import { until, untilAsync } from "./support/wait.ts";

const options = { schema: Schema.Int };

type Ending = "success" | "failure" | "interrupted";

const endingOf = (exit: Exit.Exit<unknown, unknown>): Ending => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return exit.cause.reasons.some((reason) => reason._tag === "Interrupt")
    ? "interrupted"
    : "failure";
};

/** A source of `count` numbers that counts what was pulled from it and says how it ended. */
const counted = (count: number, { oneByOne = true, failAt = 0 } = {}) => {
  const seen = { ended: undefined as Ending | undefined, written: 0 };
  const base = Stream.range(1, count);
  const stream = (oneByOne ? base.pipe(Stream.rechunk(1)) : base).pipe(
    Stream.mapEffect((i) =>
      i === failAt ? Effect.fail("writer gave up") : Effect.succeed(i)
    ),
    Stream.tap((i) =>
      Effect.sync(() => {
        seen.written = i;
      })
    ),
    Stream.onExit((exit) =>
      Effect.sync(() => {
        seen.ended = endingOf(exit);
      })
    )
  );
  return { seen, stream };
};

await test("a slow reader holds the writer one item ahead: nothing is pulled before it is asked for", async () => {
  const { seen, stream } = counted(10_000);
  const leads = await Effect.runPromise(
    Effect.gen(function* slowReader() {
      const input = yield* toIIIStream(stream, options);
      const lead: number[] = [];
      let read = 0;
      yield* fromIIIStream(input, options).pipe(
        Stream.take(200),
        Stream.runForEach(() =>
          Effect.andThen(
            Effect.yieldNow,
            Effect.sync(() => {
              read += 1;
              lead.push(seen.written - read);
            })
          )
        )
      );
      return lead;
    })
  );
  assert.equal(leads.length, 200);
  assert.ok(Math.max(...leads) <= 1, `lead ${Math.max(...leads)}`);
});

await test("the source is pulled a chunk at a time: a generator under Stream.fromIterable runs 4,096 items ahead", async () => {
  let pulled = 0;
  const source = function* source() {
    for (let i = 1; i <= 10_000; i += 1) {
      pulled = i;
      yield i;
    }
  };
  const pulledAtRead = await Effect.runPromise(
    Effect.gen(function* firstItems() {
      const input = yield* toIIIStream(Stream.fromIterable(source()), options);
      const seen: number[] = [];
      yield* fromIIIStream(input, options).pipe(
        Stream.take(3),
        Stream.runForEach(() =>
          Effect.sync(() => {
            seen.push(pulled);
          })
        )
      );
      return seen;
    })
  );
  assert.deepEqual(pulledAtRead, [4096, 4096, 4096]);
});

await test("a reader that stops early ends the writer's stream as a success, not an interruption", async () => {
  const { seen, stream } = counted(100_000);
  await Effect.runPromise(
    Effect.gen(function* stopEarly() {
      const input = yield* toIIIStream(stream, options);
      return yield* Stream.runCollect(
        fromIIIStream(input, options).pipe(Stream.take(10))
      );
    })
  );
  await untilAsync(
    "the writer's stream ends",
    () => seen.ended !== undefined,
    () => seen
  );
  assert.equal(seen.ended, "success");
  assert.ok(seen.written <= 11, `wrote ${seen.written}`);
});

await test("an interrupted reader ends the writer's stream, again as a success", async () => {
  const { seen, stream } = counted(100_000);
  await Effect.runPromise(
    Effect.gen(function* interruptReader() {
      const input = yield* toIIIStream(stream, options);
      let read = 0;
      const fiber = yield* Effect.forkChild(
        fromIIIStream(input, options).pipe(
          Stream.runForEach(() =>
            Effect.andThen(
              Effect.yieldNow,
              Effect.sync(() => {
                read += 1;
              })
            )
          )
        )
      );
      yield* until("the reader has read 50", () => read >= 50);
      yield* Fiber.interrupt(fiber);
    })
  );
  await untilAsync(
    "the writer's stream ends",
    () => seen.ended !== undefined,
    () => seen
  );
  assert.equal(seen.ended, "success");
  assert.ok(seen.written < 100, `wrote ${seen.written}`);
});

await test("a failing writer ends its own stream as a failure; the reader gets StreamFailed after what came before", async () => {
  const { seen, stream } = counted(1000, { failAt: 501 });
  const outcome = await Effect.runPromise(
    Effect.gen(function* failing() {
      const input = yield* toIIIStream(stream, options);
      let read = 0;
      const error = yield* fromIIIStream(input, options).pipe(
        Stream.runForEach(() =>
          Effect.sync(() => {
            read += 1;
          })
        ),
        Effect.flip
      );
      return { error, read };
    })
  );
  assert.equal(outcome.read, 500);
  assert.equal(outcome.error._tag, "StreamFailed");
  assert.equal(seen.ended, "failure");
});

const numbers = defineFunction({
  description: "Returns a stream of numbers.",
  id: "map::numbers",
  input: Schema.Struct({ count: Schema.Int }),
  output: Schema.Struct({ items: IIIStream }),
});

await test("the writer's wide event is written before the reader reads anything, and says success whatever the stream does", async () => {
  const events: WideEvent[] = [];
  const { seen, stream } = counted(1000, { failAt: 501 });
  const worker = serve(
    implement(numbers, () =>
      Effect.map(toIIIStream(stream, options), (items) => ({ items }))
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
  const atFirstRead = await Effect.runPromise(
    Effect.gen(function* acrossACall() {
      const { items } = yield* call(numbers, { count: 1000 });
      let eventsAtFirst = -1;
      yield* fromIIIStream(items, options).pipe(
        Stream.runForEach(() =>
          Effect.sync(() => {
            if (eventsAtFirst < 0) {
              eventsAtFirst = events.length;
            }
          })
        ),
        Effect.ignore
      );
      return eventsAtFirst;
    }).pipe(Effect.provide(worker))
  );
  assert.equal(atFirstRead, 1);
  assert.equal(events[0]?.outcome, "success");
  assert.equal(seen.ended, "failure");
  // Nothing about the stream reaches the event after the handler returned.
  assert.equal(events.length, 1);
});
