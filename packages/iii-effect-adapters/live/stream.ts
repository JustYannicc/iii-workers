// Effect Streams across the engine in III_URL: a producer worker and a reader worker, two
// connections in this process. Nothing outlives them: functions leave with their worker.
import { Effect, Exit, Layer, Schema, Stream } from "effect";
import { call, defineFunction, implement, layer, serve } from "iii-effect";

import { fromIIIStream, IIIStream, toIIIStream } from "../src/stream.ts";

const producerName = `signalbox-live-stream-${process.pid}`;
const readerName = `${producerName}-reader`;

const Reading = Schema.Struct({
  at: Schema.Date,
  i: Schema.Int,
  pad: Schema.optionalKey(Schema.String),
});
const options = { schema: Reading };

const numbers = defineFunction({
  description:
    "Returns a stream of `count` readings, each padded by `pad` bytes; it fails at `failAt`.",
  id: `${producerName}::numbers`,
  input: Schema.Struct({
    count: Schema.Int,
    failAt: Schema.optionalKey(Schema.Int),
    pad: Schema.optionalKey(Schema.Int),
  }),
  output: Schema.Struct({ readings: IIIStream }),
});

const sum = defineFunction({
  description: "Counts and sums the readings of a stream sent in the payload.",
  id: `${producerName}::sum`,
  input: Schema.Struct({ readings: IIIStream }),
  output: Schema.Struct({ count: Schema.Int, total: Schema.Int }),
});

class GaveUp extends Schema.TaggedError<GaveUp>()("GaveUp", {
  at: Schema.Int,
}) {}

// What the producer did, as the producer saw it: values pulled and whether its stream ended.
const producer = { ended: false, written: 0 };

const numbersLive = implement(numbers, ({ count, failAt, pad }) =>
  Effect.gen(function* produce() {
    producer.ended = false;
    producer.written = 0;
    const padding = pad === undefined ? {} : { pad: "x".repeat(pad) };
    const source = Stream.range(1, count).pipe(
      // One value per pull, so `written` counts what the reader's pace let through.
      Stream.rechunk(1),
      Stream.mapEffect((i) =>
        i === failAt ? Effect.fail(new GaveUp({ at: i })) : Effect.succeed(i)
      ),
      Stream.map((i) => {
        producer.written = i;
        return { at: new Date(), i, ...padding };
      }),
      Stream.ensuring(
        Effect.sync(() => {
          producer.ended = true;
        })
      )
    );
    return { readings: yield* toIIIStream(source, options) };
  })
);

const sumLive = implement(sum, ({ readings }) =>
  fromIIIStream(readings, options).pipe(
    Stream.runFold(
      () => ({ count: 0, total: 0 }),
      (acc, reading) => ({ count: acc.count + 1, total: acc.total + reading.i })
    ),
    Effect.orDie
  )
);

const failed: string[] = [];
const check = (ok: boolean, line: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
  if (!ok) {
    failed.push(line);
  }
};

const program = Effect.gen(function* liveStream() {
  // Registration is not awaited by serve: give the engine a moment to list the functions.
  yield* Effect.sleep("500 millis");

  const started = Date.now();
  const all = yield* call(numbers, { count: 1000 });
  const read = yield* fromIIIStream(all.readings, options).pipe(
    Stream.runFold(
      () => ({ count: 0, dates: true, total: 0 }),
      (acc, reading) => ({
        count: acc.count + 1,
        dates: acc.dates && reading.at instanceof Date,
        total: acc.total + reading.i,
      })
    )
  );
  check(
    read.count === 1000 && read.total === 500_500 && read.dates,
    `returned stream: read ${read.count} readings, sum ${read.total}, dates decoded, ${Date.now() - started} ms`
  );

  // Small values all fit in the engine's and the sockets' buffers (a few MiB): 16 KiB each do not.
  const many = yield* call(numbers, { count: 100_000, pad: 16_384 });
  const ten = yield* fromIIIStream(many.readings, options).pipe(
    Stream.take(10),
    Stream.runCollect
  );
  yield* Effect.sleep("1 second");
  check(
    ten.length === 10 && producer.ended && producer.written < 100_000,
    `took ${ten.length} of 100000 (16 KiB each): the producer wrote ${producer.written} and its stream ended (${producer.ended})`
  );

  const dying = yield* call(numbers, { count: 1000, failAt: 501 });
  const counted = { n: 0 };
  const aborted = yield* fromIIIStream(dying.readings, options).pipe(
    Stream.runForEach(() =>
      Effect.sync(() => {
        counted.n += 1;
      })
    ),
    Effect.flip
  );
  check(
    aborted.code === "STREAM_ABORTED" && counted.n === 500,
    `producer failed with GaveUp after 500: reader read ${counted.n}, then ${aborted._tag}{${aborted.code}}: ${aborted.message}`
  );

  const sent = yield* toIIIStream(
    Stream.range(1, 1000).pipe(Stream.map((i) => ({ at: new Date(), i }))),
    options
  );
  const summed = yield* call(sum, { readings: sent });
  check(
    summed.count === 1000 && summed.total === 500_500,
    `stream in the payload: the callee counted ${summed.count}, sum ${summed.total}`
  );
});

const producerLayer = serve(numbersLive, sumLive).pipe(
  Layer.provide(
    layer({
      description: "Live check of toIIIStream.",
      name: producerName,
      version: "0.0.0-live",
    })
  )
);
const readerLayer = layer({
  description: "Live check of fromIIIStream.",
  name: readerName,
  version: "0.0.0-live",
});

const exit = await Effect.runPromiseExit(
  program.pipe(Effect.provide(Layer.merge(producerLayer, readerLayer)))
);
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failed.push("the script failed");
}
console.log(
  failed.length === 0 ? "all checks passed" : `${failed.length} failed`
);
process.exit(failed.length === 0 ? 0 : 1);
