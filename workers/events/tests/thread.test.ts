import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { test, vi } from "vitest";

import { Recording } from "../src/handlers.ts";
import type { Counts } from "../src/intake.ts";
import { settings } from "../src/settings.ts";
import { recorderThread } from "../src/thread.ts";
import type {
  FromRecorder,
  RecorderData,
  RecorderThread,
  ToRecorder,
} from "../src/thread.ts";
import { DEFAULTS, NOON } from "./harness.ts";

const COUNTS: Counts = {
  caughtUp: 0,
  dropped: 0,
  duplicates: 0,
  engineDropped: undefined,
  lastStored: undefined,
  received: 3,
  removed: 0,
  since: NOON,
  skipped: 0,
  state: "recording",
  stored: 3,
  waiting: 0,
};

/** A recorder thread as the worker sees one: what it was started with and told, and its end. */
const fakeThreads = (behaviour: { readonly stops: boolean }) => {
  const started: {
    readonly data: RecorderData;
    readonly told: ToRecorder[];
    /** Make the thread report counts, fail, or end, as the real one would. */
    readonly emit: {
      readonly message: (message: FromRecorder) => void;
      readonly error: (error: Error) => void;
      readonly exit: (code: number) => void;
    };
    terminated: boolean;
  }[] = [];
  const start = (data: RecorderData): RecorderThread => {
    const onMessage: ((message: FromRecorder) => void)[] = [];
    const onError: ((error: Error) => void)[] = [];
    const onExit: ((code: number) => void)[] = [];
    const exit = (code: number) => {
      for (const listener of onExit.splice(0)) {
        listener(code);
      }
    };
    const life = {
      data,
      emit: {
        error: (error: Error) => {
          for (const listener of onError) {
            listener(error);
          }
        },
        exit,
        message: (message: FromRecorder) => {
          for (const listener of onMessage) {
            listener(message);
          }
        },
      },
      terminated: false,
      told: [] as ToRecorder[],
    };
    started.push(life);
    const on: RecorderThread["on"] = (
      event: "message" | "error",
      listener: ((message: FromRecorder) => void) | ((error: Error) => void)
    ) => {
      if (event === "message") {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the overload pairs each event with its listener.
        onMessage.push(listener as (message: FromRecorder) => void);
      } else {
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- as above.
        onError.push(listener as (error: Error) => void);
      }
    };
    return {
      on,
      once: (_event, listener) => {
        onExit.push(listener);
      },
      postMessage: (message) => {
        life.told.push(message);
        if (message.type === "stop" && behaviour.stops) {
          setImmediate(() => {
            exit(0);
          });
        }
      },
      terminate: async () => {
        life.terminated = true;
        exit(1);
        return await Promise.resolve(1);
      },
    };
  };
  return { start, started };
};

const layerOf = (start: (data: RecorderData) => RecorderThread) =>
  recorderThread(start, {
    file: "/nowhere/events.sqlite",
    name: "events",
    restartAfter: 20,
    version: "0.0.1",
  }).pipe(Layer.provide(settings.of(DEFAULTS)));

const pause = (ms: number) => Effect.sleep(ms);

/** Wait until `count` recorders have been started (the layer starts the first in the background), up to 5 s. */
const started = (
  threads: { readonly started: readonly unknown[] },
  count: number
) =>
  Effect.gen(function* untilStarted() {
    for (
      let waited = 0;
      threads.started.length < count && waited < 5000;
      waited += 5
    ) {
      yield* pause(5);
    }
  });

test("the recorder thread starts with the settings, reports its counts, and is stopped at the end", async () => {
  const threads = fakeThreads({ stops: true });
  const seen = await Effect.runPromise(
    Effect.gen(function* running() {
      const recording = yield* Recording;
      yield* started(threads, 1);
      const before = yield* recording.counts;
      threads.started[0]?.emit.message({ type: "counts", value: COUNTS });
      return { after: yield* recording.counts, before };
    }).pipe(Effect.provide(layerOf(threads.start)))
  );
  assert.equal(seen.before, undefined);
  assert.deepEqual(seen.after, COUNTS);
  assert.equal(threads.started.length, 1);
  const [life] = threads.started;
  assert.deepEqual(life?.data, {
    file: "/nowhere/events.sqlite",
    name: "events",
    role: "events-recorder",
    settings: {
      catchUp: DEFAULTS.catchUp,
      maxMegabytes: DEFAULTS.maxMegabytes,
      neverStore: DEFAULTS.neverStore,
      record: DEFAULTS.record,
      retentionDays: DEFAULTS.retentionDays,
    },
    version: "0.0.1",
  });
  // Told to stop at the end, and before that at most the settings it was started with (whether
  // that message comes before the stop depends on which fiber runs first, not on the recorder).
  const told = life?.told.map(({ type }) => type) ?? [];
  assert.equal(told.at(-1), "stop");
  assert.ok(
    told.slice(0, -1).every((type) => type === "settings"),
    told.join(",")
  );
  assert.equal(life?.terminated, false);
});

test("a recorder that ends by itself is started again, and its old counts are not shown", async (t) => {
  // The restart is said on stderr; watched, not replaced.
  const said = vi.spyOn(console, "error");
  t.onTestFinished(() => {
    said.mockRestore();
  });
  const threads = fakeThreads({ stops: true });
  const counts = await Effect.runPromise(
    Effect.gen(function* running() {
      const recording = yield* Recording;
      yield* started(threads, 1);
      threads.started[0]?.emit.message({ type: "counts", value: COUNTS });
      threads.started[0]?.emit.exit(1);
      // The ended recorder's counts go when its life is released: wait for that, up to 5 s.
      let between = yield* recording.counts;
      for (
        let waited = 0;
        between !== undefined && waited < 5000;
        waited += 5
      ) {
        yield* pause(5);
        between = yield* recording.counts;
      }
      yield* started(threads, 2);
      return { between, lives: threads.started.length };
    }).pipe(Effect.provide(layerOf(threads.start)))
  );
  assert.equal(counts.between, undefined);
  assert.equal(counts.lives, 2);
  // The one that had already ended is neither told to stop nor ended again.
  assert.equal(
    threads.started[0]?.told.some(({ type }) => type === "stop"),
    false
  );
  assert.equal(threads.started[0]?.terminated, false);
  assert.equal(threads.started[1]?.told.at(-1)?.type, "stop");
});

test("an error in the thread does not end the worker", async (t) => {
  // Watched, not replaced: the error still reaches stderr.
  const said = vi.spyOn(console, "error");
  t.onTestFinished(() => {
    said.mockRestore();
  });
  const threads = fakeThreads({ stops: true });
  await Effect.runPromise(
    Effect.gen(function* running() {
      yield* Recording;
      yield* started(threads, 1);
      threads.started[0]?.emit.error(new Error("out of memory"));
      yield* pause(5);
    }).pipe(Effect.provide(layerOf(threads.start)))
  );
  assert.match(String(said.mock.calls[0]?.[0]), /out of memory/u);
});
