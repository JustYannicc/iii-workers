// Backpressure of an Effect Stream across the engine in III_URL, measured: the writer is a worker in
// a child process (so its memory is its own), the reader a worker in this one. Each case calls the
// writer for a stream and reads it slowly, stops early, is interrupted, or meets a failing writer,
// and asks the writer how far it got, how much memory it holds, and how its stream ended. Then it
// reads the writer's wide event of that call. Functions leave with their workers; the channels the
// engine opened close with the streams.
//   pnpm --filter iii-effect-adapters live live/map-stream-backpressure.ts
import { fork } from "node:child_process";
import type { ChildProcess } from "node:child_process";

import {
  Effect,
  Exit,
  Fiber,
  Layer,
  Predicate,
  Schedule,
  Schema,
  Stream,
} from "effect";
import type { Scope } from "effect";
import {
  call,
  defineFunction,
  EvlogLogger,
  implement,
  layer,
  runMain,
  serve,
} from "iii-effect";
import type { IIIWorker } from "iii-effect";

import { fromIIIStream, IIIStream, toIIIStream } from "../src/stream.ts";

const role = process.argv[2] === "writer" ? "writer" : "reader";
const runId = role === "writer" ? (process.argv[3] ?? "") : `${process.pid}`;
const writerName = `effx-stream-${runId}`;

const Item = Schema.Struct({ i: Schema.Int, pad: Schema.String });

const numbers = defineFunction({
  description:
    "Returns a stream of `count` items padded to `bytes` each; it fails at `failAt`.",
  id: `${writerName}::numbers`,
  input: Schema.Struct({
    bytes: Schema.Int,
    count: Schema.Int,
    failAt: Schema.optionalKey(Schema.Int),
    run: Schema.Int,
  }),
  output: Schema.Struct({ items: IIIStream }),
});

const Progress = Schema.Struct({
  arrayBuffers: Schema.Int,
  ended: Schema.optionalKey(Schema.String),
  endedAfterMs: Schema.optionalKey(Schema.Int),
  heapUsed: Schema.Int,
  rss: Schema.Int,
  written: Schema.Int,
});

const progress = defineFunction({
  description:
    "How far stream `run` got: items pulled, how it ended, and the writer's memory after a GC.",
  id: `${writerName}::progress`,
  input: Schema.Struct({ run: Schema.Int }),
  output: Progress,
});

// ---- The writer (child process) ----

interface Run {
  ended: string | undefined;
  endedAt: number;
  readonly startedAt: number;
  written: number;
}

const endingOf = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    return "success";
  }
  return exit.cause.reasons.some((reason) => reason._tag === "Interrupt")
    ? "interrupted"
    : "failure";
};

// Each stream's own record: a stream the reader left can end after the next one started.
const runs = new Map<number, Run>();

const memory = () => {
  // Started with --expose-gc: what the writer still holds, not what it has yet to collect.
  const gc: unknown = Reflect.get(globalThis, "gc");
  if (typeof gc === "function") {
    Reflect.apply(gc, globalThis, []);
  }
  const used = process.memoryUsage();
  return {
    arrayBuffers: used.arrayBuffers,
    heapUsed: used.heapUsed,
    rss: used.rss,
  };
};

const numbersLive = implement(numbers, ({ bytes, count, failAt, run }) =>
  Effect.gen(function* produce() {
    const log = yield* EvlogLogger;
    log.set({ stream: { bytes, count, failAt, run } });
    const last: Run = {
      ended: undefined,
      endedAt: 0,
      startedAt: Date.now(),
      written: 0,
    };
    runs.set(run, last);
    const pad = "x".repeat(bytes);
    const source = Stream.range(1, count).pipe(
      // One item per pull, so `written` counts what the reader's pace let through.
      Stream.rechunk(1),
      Stream.mapEffect((i) =>
        i === failAt ? Effect.fail(`gave up at ${i}`) : Effect.succeed(i)
      ),
      Stream.map((i) => {
        last.written = i;
        return { i, pad };
      }),
      Stream.onExit((exit) =>
        Effect.sync(() => {
          last.endedAt = Date.now();
          last.ended = endingOf(exit);
        })
      )
    );
    return {
      items: yield* toIIIStream(source, { schema: Item }),
    };
  })
);

const progressLive = implement(progress, ({ run }) =>
  Effect.sync(() => {
    const last = runs.get(run) ?? {
      ended: undefined,
      endedAt: 0,
      startedAt: 0,
      written: 0,
    };
    return {
      ...memory(),
      ...(last.ended === undefined
        ? {}
        : {
            ended: last.ended,
            endedAfterMs: last.endedAt - last.startedAt,
          }),
      written: last.written,
    };
  })
);

// ---- The reader (this process) ----

const logsList = defineFunction({
  description: "Stored OpenTelemetry log records, filtered by trace id.",
  id: "engine::logs::list",
  input: Schema.Struct({ limit: Schema.Int, trace_id: Schema.String }),
  output: Schema.Struct({ logs: Schema.Array(Schema.Json) }),
});

const failed: string[] = [];
const check = (ok: boolean, line: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${line}`);
  if (!ok) {
    failed.push(line);
  }
};

const mib = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MiB`;

const field = (value: unknown, key: string): unknown =>
  Predicate.hasProperty(value, key) ? value[key] : undefined;

/** The writer's wide event for `functionId` in `traceId`, as the engine stored it. */
const wideEventOf = (traceId: string, functionId: string) =>
  Effect.gen(function* findEvent() {
    // Wide events leave the writer in a batch: wait for it.
    for (const _ of Array.from({ length: 20 })) {
      const { logs } = yield* call(logsList, { limit: 200, trace_id: traceId });
      const found = logs
        .map((record) => {
          const body = field(record, "body");
          if (typeof body !== "string") {
            return null;
          }
          try {
            const parsed: unknown = JSON.parse(body);
            return parsed;
          } catch {
            return null;
          }
        })
        .find((event) => field(event, "action") === functionId);
      if (found !== undefined && found !== null) {
        return found;
      }
      yield* Effect.sleep("500 millis");
    }
    return null;
  });

const describe = (event: unknown) =>
  event === null
    ? "no wide event found"
    : `outcome ${String(field(event, "outcome"))}, ${String(field(event, "durationMs"))} ms`;

/** Runs `body` in a span of its own and returns its trace id with its result. */
const traced = <A, E, R>(name: string, body: Effect.Effect<A, E, R>) =>
  Effect.gen(function* inSpan() {
    const span = yield* Effect.orDie(Effect.currentSpan);
    return { result: yield* body, traceId: span.traceId };
  }).pipe(Effect.withSpan(name));

let nextRun = 0;
/** A new stream from the writer, with the id its progress is asked by. */
const open = (input: {
  readonly bytes: number;
  readonly count: number;
  readonly failAt?: number;
}) =>
  Effect.gen(function* openStream() {
    nextRun += 1;
    const run = nextRun;
    const { items } = yield* call(numbers, { ...input, run });
    return { items, progressOf: call(progress, { run }) };
  });

/** What the writer holds after a GC, beyond what it held before any stream: heap and buffers. */
const held = (now: typeof Progress.Type, baseline: typeof Progress.Type) =>
  mib(
    now.heapUsed + now.arrayBuffers - baseline.heapUsed - baseline.arrayBuffers
  );

/** Reads `first` items, then stops reading and waits until the writer stops too. */
const stalledRead = (bytes: number, first: number) =>
  Effect.scoped(
    Effect.gen(function* stalled() {
      const { items, progressOf } = yield* open({ bytes, count: 1_000_000 });
      const reader = yield* fromIIIStream(items, { schema: Item }).pipe(
        Stream.toPull
      );
      for (const _ of Array.from({ length: first })) {
        yield* reader;
      }
      // The writer goes on until every buffer between it and the reader is full.
      let previous = -1;
      let now = yield* progressOf;
      const started = Date.now();
      while (now.written !== previous && Date.now() - started < 30_000) {
        previous = now.written;
        yield* Effect.sleep("1 second");
        now = yield* progressOf;
      }
      return { ahead: now.written - first, now };
    })
  );

const cases = Effect.gen(function* measure() {
  // Registration is not awaited by serve: wait until the writer answers.
  const baseline = yield* call(progress, { run: 0 }).pipe(
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 })
  );
  console.log(
    `     writer before any stream: heap ${mib(baseline.heapUsed)}, array buffers ${mib(baseline.arrayBuffers)}, rss ${mib(baseline.rss)}`
  );

  // 1. A stalled reader: how much fits between the writer and a reader that stopped reading.
  for (const bytes of [40, 1024, 16_384, 65_536, 262_144]) {
    const { ahead, now } = yield* stalledRead(bytes, 10);
    // Each item is one NDJSON line: the padding plus about 20 bytes.
    check(
      now.ended === undefined && ahead < 1_000_000 - 10,
      `stalled reader, ${bytes} B items: the writer stopped ${ahead} items (${mib(ahead * (bytes + 20))}) ahead and waits; it holds ${held(now, baseline)} more than before any stream`
    );
  }

  // 2. A reader slower than the writer, through 64 MiB: the lead stays what the buffers hold.
  const slow = yield* Effect.gen(function* slowRead() {
    const { items, progressOf } = yield* open({
      bytes: 16_384,
      count: 100_000,
    });
    let read = 0;
    let maxLead = 0;
    let maxHeld = 0;
    let atEnd = 0;
    yield* fromIIIStream(items, { schema: Item }).pipe(
      Stream.take(4000),
      Stream.runForEach(() =>
        Effect.gen(function* oneItem() {
          read += 1;
          if (read % 250 === 0) {
            const now = yield* progressOf;
            maxLead = Math.max(maxLead, now.written - read);
            atEnd = now.written - read;
            maxHeld = Math.max(
              maxHeld,
              now.heapUsed +
                now.arrayBuffers -
                baseline.heapUsed -
                baseline.arrayBuffers
            );
          }
          yield* Effect.sleep("1 millis");
        })
      )
    );
    return { atEnd, maxHeld, maxLead, read };
  });
  check(
    slow.read === 4000 && slow.maxLead < 10_000,
    `slow reader, 4000 x 16 KiB at 1 ms each: the writer led by at most ${slow.maxLead} items (${mib(slow.maxLead * 16_404)}), ${slow.atEnd} at the end; it held at most ${mib(slow.maxHeld)} more than before any stream`
  );

  // 3. A reader that stops early.
  const early = yield* traced(
    "early stop",
    Effect.gen(function* stopEarly() {
      const { items, progressOf } = yield* open({
        bytes: 16_384,
        count: 100_000,
      });
      const ten = yield* fromIIIStream(items, { schema: Item }).pipe(
        Stream.take(10),
        Stream.runCollect
      );
      yield* Effect.sleep("2 seconds");
      return { now: yield* progressOf, taken: ten.length };
    })
  );
  const earlyEvent = yield* wideEventOf(early.traceId, numbers.id);
  check(
    early.result.taken === 10 && early.result.now.ended !== undefined,
    `reader took 10 of 100000 (16 KiB) and left: the writer wrote ${early.result.now.written}, and its stream ended with ${early.result.now.ended} ${early.result.now.endedAfterMs} ms after the call; the writer's wide event: ${describe(earlyEvent)}`
  );

  // 4. A writer that fails.
  const failing = yield* traced(
    "writer fails",
    Effect.gen(function* writerFails() {
      const { items, progressOf } = yield* open({
        bytes: 100,
        count: 1000,
        failAt: 501,
      });
      let read = 0;
      const error = yield* fromIIIStream(items, { schema: Item }).pipe(
        Stream.runForEach(() =>
          Effect.sync(() => {
            read += 1;
          })
        ),
        Effect.flip
      );
      return { error, now: yield* progressOf, read };
    })
  );
  const failingEvent = yield* wideEventOf(failing.traceId, numbers.id);
  check(
    failing.result.read === 500 &&
      failing.result.error.code === "STREAM_ABORTED" &&
      failing.result.now.ended === "failure",
    `writer failed at 501: the reader read ${failing.result.read}, then ${failing.result.error.code}: "${failing.result.error.message}"; the writer's stream ended with ${failing.result.now.ended}; the writer's wide event: ${describe(failingEvent)}`
  );

  // 5. A reader interrupted mid-stream.
  const interrupted = yield* traced(
    "reader interrupted",
    Effect.gen(function* interruptReader() {
      const { items, progressOf } = yield* open({
        bytes: 16_384,
        count: 100_000,
      });
      let read = 0;
      const fiber = yield* Effect.forkChild(
        fromIIIStream(items, { schema: Item }).pipe(
          Stream.runForEach(() =>
            Effect.andThen(
              Effect.sync(() => {
                read += 1;
              }),
              Effect.sleep("5 millis")
            )
          )
        )
      );
      yield* Effect.sleep("500 millis");
      const before = yield* progressOf;
      yield* Fiber.interrupt(fiber);
      const at = read;
      yield* Effect.sleep("2 seconds");
      return { before, now: yield* progressOf, read: at };
    })
  );
  const interruptedEvent = yield* wideEventOf(interrupted.traceId, numbers.id);
  check(
    interrupted.result.now.ended !== undefined,
    `reader interrupted after ${interrupted.result.read} items (16 KiB), the writer then at ${interrupted.result.before.written}: it wrote ${interrupted.result.now.written} in all, and its stream ended with ${interrupted.result.now.ended}; the writer's wide event: ${describe(interruptedEvent)}`
  );
});

const writerLayer = serve(numbersLive, progressLive).pipe(
  Layer.provide(
    layer({
      description: "Throwaway writer measuring stream backpressure.",
      name: writerName,
      version: "0.0.0-live",
    })
  )
);

const startWriter = Effect.acquireRelease(
  Effect.sync(() =>
    fork(import.meta.filename, ["writer", runId], {
      execArgv: [...process.execArgv, "--expose-gc"],
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    })
  ),
  (child: ChildProcess) =>
    Effect.callback<undefined>((resume) => {
      if (child.exitCode !== null) {
        resume(Effect.undefined);
        return;
      }
      child.once("exit", () => {
        resume(Effect.undefined);
      });
      child.kill("SIGTERM");
    })
);

const readerProgram: Effect.Effect<void, unknown, IIIWorker | Scope.Scope> =
  Effect.andThen(startWriter, cases);

if (role === "writer") {
  runMain(writerLayer);
} else {
  const exit = await Effect.runPromiseExit(
    Effect.scoped(readerProgram).pipe(
      Effect.provide(
        layer({
          description: "Throwaway reader measuring stream backpressure.",
          name: `${writerName}-reader`,
          version: "0.0.0-live",
        })
      )
    )
  );
  if (Exit.isFailure(exit)) {
    console.error(exit.cause);
    failed.push("the script failed");
  }
  console.log(
    failed.length === 0 ? "all checks passed" : `${failed.length} failed`
  );
  process.exit(failed.length === 0 ? 0 : 1);
}
