// The recorder reading the engine's recent logs for what did not arrive live: at its start, when
// the engine says it dropped records for the observer, and when the connection comes back.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, PubSub, Schema, Stream } from "effect";
import { defineFunction, implement, serve, testLayer } from "iii-effect";

import { Recorder, recorder } from "../src/recorder.ts";
import {
  DEFAULTS,
  logRecord,
  NOON,
  openStore,
  temporaryFile,
} from "./harness.ts";

// The two engine functions the recorder asks, as stand-ins on the test layer.
const logsList = defineFunction({
  description: "The engine's newest log records.",
  id: "engine::logs::list",
  input: Schema.Struct({ limit: Schema.Int }),
  output: Schema.Struct({ logs: Schema.Array(Schema.Unknown) }),
});
const observerGet = defineFunction({
  description: "One observer, with what the engine dropped for it.",
  id: "engine::observers::get",
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Struct({
    dropped: Schema.Record(Schema.String, Schema.Int),
  }),
});

const wide = (n: number) => logRecord({ n, spanId: `s${n}` }, NOON - n * 1000);

await test("the recorder reads the engine's logs at its start and again when the connection comes back", async (t) => {
  const file = temporaryFile((remove) => {
    t.after(remove);
  });
  const engine = {
    dropped: {} as Record<string, number>,
    logs: [wide(1), wide(2), { attributes: {}, body: "a log line" }],
    reads: 0,
  };
  const counts = await Effect.runPromise(
    Effect.gen(function* running() {
      const reconnected = yield* PubSub.unbounded<undefined>();
      const worker = recorder({
        file,
        name: "signalbox-events",
        now: () => NOON,
        settings: () => ({ ...DEFAULTS, catchUp: true }),
      }).pipe(
        Layer.provideMerge(
          serve(
            implement(logsList, () =>
              Effect.sync(() => {
                engine.reads += 1;
                return { logs: engine.logs };
              })
            ),
            implement(observerGet, () =>
              Effect.sync(() => ({ dropped: engine.dropped }))
            )
          )
        ),
        Layer.provideMerge(
          testLayer({ reconnects: Stream.fromPubSub(reconnected) })
        )
      );
      return yield* Effect.gen(function* watching() {
        const { counts: read } = yield* Recorder;
        const settled = (reads: number) =>
          Effect.gen(function* waiting() {
            for (
              let tries = 0;
              tries < 400 && engine.reads < reads;
              tries += 1
            ) {
              yield* Effect.sleep("10 millis");
            }
            yield* Effect.sleep("20 millis");
            return yield* read;
          });
        // At its start: the two wide events, and not the log line.
        const atStart = yield* settled(1);
        // The connection comes back: a third event is in the engine's log by then.
        engine.logs = [...engine.logs, wide(3)];
        yield* PubSub.publish(reconnected, undefined);
        const afterReconnect = yield* settled(2);
        return { afterReconnect, atStart };
      }).pipe(Effect.provide(worker));
    })
  );
  assert.equal(counts.atStart.state, "recording");
  assert.deepEqual(
    [counts.atStart.caughtUp, counts.atStart.duplicates],
    [2, 0]
  );
  assert.deepEqual(counts.atStart.engineDropped, {});
  // Read again after the reconnect: one new event, the two it had are recognised.
  assert.deepEqual(
    [counts.afterReconnect.caughtUp, counts.afterReconnect.duplicates],
    [3, 2]
  );
  const store = openStore(file);
  t.after(store.close);
  assert.equal(store.writer.span().events, 3);
});

await test("when the engine reports drops for the observer, the recorder reads its logs again", async (t) => {
  const file = temporaryFile((remove) => {
    t.after(remove);
  });
  const engine = { reads: 0 };
  const counts = await Effect.runPromise(
    Effect.gen(function* watching() {
      const { counts: read } = yield* Recorder;
      // Once at its start, and once more for the drops the engine reports at the first look.
      for (let tries = 0; tries < 400 && engine.reads < 2; tries += 1) {
        yield* Effect.sleep("10 millis");
      }
      yield* Effect.sleep("20 millis");
      return yield* read;
    }).pipe(
      Effect.provide(
        recorder({
          file,
          name: "signalbox-events",
          now: () => NOON,
          settings: () => ({ ...DEFAULTS, catchUp: true }),
        }).pipe(
          Layer.provideMerge(
            serve(
              implement(logsList, () =>
                Effect.sync(() => {
                  engine.reads += 1;
                  return { logs: [wide(1)] };
                })
              ),
              implement(observerGet, () =>
                Effect.succeed({ dropped: { INACTIVE: 4, OVERFLOW: 12 } })
              )
            )
          ),
          Layer.provideMerge(testLayer())
        )
      )
    )
  );
  assert.equal(engine.reads, 2);
  assert.deepEqual(counts.engineDropped, { INACTIVE: 4, OVERFLOW: 12 });
  assert.deepEqual([counts.caughtUp, counts.duplicates], [1, 1]);
});
