// The recorder reading the engine's recent logs for what did not arrive live: at its start, when
// the engine says it dropped records for the observer, and when the connection comes back.
import assert from "node:assert/strict";

import { Effect, Layer, PubSub, Schema, Stream } from "effect";
import {
  defineFunction,
  forceKeyGuard,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { test } from "vitest";

import { Recorder, recorder } from "../src/recorder.ts";
import {
  DEFAULTS,
  logRecord,
  NOON,
  openStore,
  temporaryFile,
  waitFor,
} from "./harness.ts";

// The two engine functions the recorder asks, as stand-ins on the test layer.
const logsList = defineFunction({
  description: "The engine's newest log records.",
  id: "engine::logs::list",
  input: Schema.Struct({ limit: Schema.Int }),
  output: Schema.Struct({ logs: Schema.Array(Schema.Unknown) }),
});
// The key guard on, as on a runtime that fails iii-effect's key self-test.
forceKeyGuard();

// The engine answers the whole observer: its filters keep the keys the recorder wrote, one with
// a backslash (recorder.ts), which a runtime that fails iii-effect's key self-test checks.
const observerGet = defineFunction({
  description: "One observer, with what the engine dropped for it.",
  id: "engine::observers::get",
  input: Schema.Struct({ id: Schema.String }),
  output: Schema.Json,
});
const observerAnswer = (dropped: Record<string, number>) => ({
  capture: ["input"],
  created_at_ms: NOON,
  dropped,
  filters: {
    $and: [{ "input.attributes.evlog\\.wide_event": { $eq: true } }],
  },
  fires: 0,
  fires_on: ["success"],
  function_id: "observability::on-log",
  id: "events",
  max_in_flight: 64,
  namespace: "default",
  state: "active",
  target: { function_id: "events::record", namespace: "default" },
  worker: { worker_id: "w-1", worker_name: "events" },
});

const wide = (n: number) => logRecord({ n, spanId: `s${n}` }, NOON - n * 1000);

test("the recorder reads the engine's logs at its start and again when the connection comes back", async (t) => {
  const file = temporaryFile((remove) => {
    t.onTestFinished(remove);
  });
  const engine = {
    dropped: {} as Record<string, number>,
    logs: [wide(1), wide(2), { attributes: {}, body: "a log line" }],
    reads: 0,
  };
  const counts = await Effect.runPromise(
    Effect.gen(function* running() {
      // Every listener hears each reconnect (the recorder, and the worker's own check of its
      // functions), and one that starts listening late still hears the last one.
      const reconnected = yield* PubSub.unbounded<undefined>({ replay: 1 });
      const worker = recorder({
        file,
        name: "events",
        now: () => NOON,
        own: "events",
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
              Effect.sync(() => observerAnswer(engine.dropped))
            )
          )
        ),
        Layer.provideMerge(
          testLayer({ reconnects: Stream.fromPubSub(reconnected) })
        )
      );
      return yield* Effect.gen(function* watching() {
        const { counts: read } = yield* Recorder;
        let latest = yield* read;
        // Until the recorder has written `events` of what it read back, and the engine's
        // answer about drops has come in.
        const handled = (events: number) =>
          waitFor(`${events} events read back from the engine`, () => {
            latest = Effect.runSync(read);
            return (
              latest.caughtUp + latest.duplicates >= events &&
              latest.engineDropped !== undefined
            );
          }).pipe(Effect.andThen(read));
        // At its start: the two wide events, and not the log line.
        const atStart = yield* handled(2);
        // The connection comes back: a third event is in the engine's log by then.
        engine.logs = [...engine.logs, wide(3)];
        yield* PubSub.publish(reconnected, undefined);
        // Read again: three, two of them known.
        const afterReconnect = yield* handled(5);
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
  t.onTestFinished(store.close);
  assert.equal(store.writer.span().events, 3);
});

test("when the engine reports drops for the observer, the recorder reads its logs again", async (t) => {
  const file = temporaryFile((remove) => {
    t.onTestFinished(remove);
  });
  const engine = { reads: 0 };
  const counts = await Effect.runPromise(
    Effect.gen(function* watching() {
      const { counts: read } = yield* Recorder;
      // Once at its start, and once more for the drops the engine reports at the first look:
      // the one event, stored and then recognised.
      yield* waitFor("the engine's logs read twice and handled", () => {
        const now = Effect.runSync(read);
        return now.caughtUp + now.duplicates >= 2;
      });
      return yield* read;
    }).pipe(
      Effect.provide(
        recorder({
          file,
          name: "events",
          now: () => NOON,
          own: "events",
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
                Effect.succeed(observerAnswer({ INACTIVE: 4, OVERFLOW: 12 }))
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

test("a record whose keys cannot be read reliably is skipped, and the rest of the catch-up stored", async (t) => {
  const file = temporaryFile((remove) => {
    t.onTestFinished(remove);
  });
  const unreadable = {
    ...wide(2),
    attributes: { ...wide(2).attributes, "odd\\key": true },
  };
  const counts = await Effect.runPromise(
    Effect.gen(function* watching() {
      const { counts: read } = yield* Recorder;
      yield* waitFor("the engine's logs read", () => {
        const now = Effect.runSync(read);
        return now.caughtUp >= 2;
      });
      return yield* read;
    }).pipe(
      Effect.provide(
        recorder({
          file,
          name: "events",
          now: () => NOON,
          own: "events",
          settings: () => ({ ...DEFAULTS, catchUp: true }),
        }).pipe(
          Layer.provideMerge(
            serve(
              implement(logsList, () =>
                Effect.succeed({ logs: [wide(1), unreadable, wide(3)] })
              ),
              implement(observerGet, () => Effect.succeed(observerAnswer({})))
            )
          ),
          Layer.provideMerge(testLayer())
        )
      )
    )
  );
  assert.equal(counts.caughtUp, 2);
});
