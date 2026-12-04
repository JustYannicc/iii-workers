// Proof on the engine in III_URL: a job every 2 seconds runs from cron, by hand, ignores a repeated
// tick, refuses a stray copy, and catches up once after its worker was stopped; a job every 20 seconds
// whose worker was down across one fire catches it up as soon as the worker is back, well before its
// next fire. Nothing is left behind.
import { Cron, Effect, Exit, Layer, Schema } from "effect";
import type { Duration } from "effect";
import { call, defineFunction, layer } from "iii-effect";
import { stateGet, stateTake } from "iii-effect/state";

import { schedule } from "../src/schedule.ts";
import type { Run } from "../src/schedule.ts";

const prefix = `signalbox-live-schedule-${process.pid}`;
const workerName = `signalbox-live-schedule-${process.pid}`;
const failures: string[] = [];

const check = (label: string, ok: boolean, detail = "") => {
  console.log(
    `${ok ? "ok  " : "FAIL"} ${label}${detail === "" ? "" : `: ${detail}`}`
  );
  if (!ok) {
    failures.push(label);
  }
};

const worker = (name = workerName) =>
  layer({
    description: "Live check of iii-effect-adapters/schedule.",
    name,
    version: "0.0.0-live",
  });

const listObservers = defineFunction({
  description: "The engine's observers of one function.",
  id: "engine::observers::list",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Struct({
    observers: Schema.Array(
      Schema.Struct({
        args: Schema.Json,
        fires: Schema.Int,
        id: Schema.String,
        state: Schema.String,
        target: Schema.Struct({ function_id: Schema.String }),
      })
    ),
  }),
});

const functionInfo = defineFunction({
  description: "What the engine knows of one function.",
  id: "engine::functions::info",
  input: Schema.Struct({ function_id: Schema.String }),
  output: Schema.Json,
});

const memory = { key: `${prefix}::tick`, scope: prefix };
const runs: Run[] = [];
const job = schedule(
  {
    cron: "*/2 * * * * *",
    description: "Live check: every 2 seconds.",
    id: `${prefix}::tick`,
    missed: { run: "once", scope: memory.scope },
  },
  (run) =>
    Effect.sync(() => {
      runs.push(run);
    })
);
// These two never fire during the check; they prove the engine accepts their expressions.
const weekdays = schedule(
  {
    cron: "0 9 * * MON-FRI",
    description: "Live check: weekday names.",
    id: `${prefix}::weekdays`,
  },
  () => Effect.void
);
const zurich = schedule(
  {
    cron: Cron.parseUnsafe("0 9 * * *", "Europe/Zurich"),
    description: "Live check: a zoned Cron.",
    id: `${prefix}::zurich`,
  },
  () => Effect.void
);
// Slow enough to tell a catch-up at start from one at the next fire.
const slowMemory = { key: `${prefix}::every20`, scope: prefix };
const slowRuns: { run: Run; received: number }[] = [];
const slow = schedule(
  {
    cron: "*/20 * * * * *",
    description: "Live check: every 20 seconds.",
    id: slowMemory.key,
    missed: { run: "once", scope: slowMemory.scope },
  },
  (run) =>
    Effect.sync(() => {
      slowRuns.push({ received: Date.now(), run });
    })
);
const ours = new Set([
  job.spec.id,
  slow.spec.id,
  weekdays.spec.id,
  zurich.spec.id,
]);

const fromCron = () => runs.filter((run) => !run.manual && !run.missed);

const waitFor = (done: () => boolean, within: Duration.Input = "12 seconds") =>
  Effect.sleep("200 millis").pipe(
    Effect.repeat({ until: done }),
    Effect.timeout(within),
    Effect.ignore
  );

const ourObservers = call(listObservers, { function_id: "cron::on-tick" }).pipe(
  Effect.map(({ observers }) =>
    observers.filter((observer) => ours.has(observer.target.function_id))
  )
);

const firstProcess = Effect.gen(function* firstProcess() {
  yield* Layer.build(
    Layer.mergeAll(job.layer, slow.layer, weekdays.layer, zurich.layer)
  );
  for (const each of [job, slow, weekdays, zurich]) {
    console.log(`observing ${each.conversion.expression} for ${each.spec.id}`);
  }
  yield* waitFor(() => fromCron().length >= 3);
  const ticked = fromCron().slice(0, 3);
  for (const run of ticked) {
    const lag = (run.actual?.getTime() ?? Number.NaN) - run.scheduled.getTime();
    console.log(
      `run scheduled=${run.scheduled.toISOString()} actual=${run.actual?.toISOString()} lag=${lag}ms`
    );
  }
  check(
    "three runs from cron, two seconds apart",
    ticked.length === 3 &&
      ticked.every(
        (run, index) =>
          index === 0 ||
          run.scheduled.getTime() -
            (ticked[index - 1]?.scheduled.getTime() ?? 0) ===
            2000
      )
  );
  check("no catch-up on the first fire", !runs.some((run) => run.missed));

  const manual = yield* call(job.spec, {});
  check("a call with {} runs the job now", manual.ran, JSON.stringify(manual));
  const [first] = ticked;
  if (first !== undefined) {
    const at = first.scheduled.toISOString();
    const again = yield* call(job.spec, {
      input: {
        actual_time: at,
        expression: job.conversion.expression,
        scheduled_time: at,
      },
    });
    check(
      "a repeated tick is ignored",
      again.skipped === "duplicate tick",
      JSON.stringify(again)
    );
  }

  const listed = yield* ourObservers;
  for (const observer of listed) {
    console.log(
      `listed id=${observer.id} target=${observer.target.function_id} args=${JSON.stringify(observer.args)} state=${observer.state}`
    );
  }
  check(
    "engine::observers::list shows the four jobs under their stable ids",
    listed.length === 4 &&
      listed.every(
        (observer) =>
          observer.id === `${observer.target.function_id}@cron::on-tick`
      )
  );

  // A stray copy of the job under another worker name, while this one runs.
  const stray = yield* Effect.exit(
    Effect.scoped(
      Layer.build(job.layer.pipe(Layer.provide(worker(`${workerName}-stray`))))
    )
  );
  const why = Exit.isFailure(stray)
    ? String(stray.cause).split("\n")[0]
    : "it started";
  check(
    "a second copy under another worker name fails to start",
    why?.includes("owned by another connection") === true,
    why
  );
  yield* waitFor(() => slowRuns.length > 0, "25 seconds");
  check(
    "the 20 s job ran from cron",
    slowRuns.length > 0 && slowRuns.every(({ run }) => !run.missed)
  );
});

const secondProcess = (stoppedAt: Date, slowLast: Date) =>
  Effect.gen(function* afterRestart() {
    const started = Date.now();
    yield* Layer.build(Layer.merge(job.layer, slow.layer));
    const missedFire = slowLast.getTime() + 20_000;
    const nextFire = missedFire + 20_000;
    yield* waitFor(
      () => slowRuns.some(({ run }) => run.scheduled.getTime() === nextFire),
      "25 seconds"
    );
    const after = runs.filter(
      (run) => !run.manual && run.scheduled > stoppedAt
    );
    for (const run of after.slice(0, 2)) {
      console.log(
        `2 s job after restart: scheduled=${run.scheduled.toISOString()} missed=${run.missed}`
      );
    }
    const [catchUp, next] = after;
    check(
      "the 2 s job catches up once, then runs its own fires",
      catchUp?.missed === true &&
        next?.missed === false &&
        catchUp.scheduled < next.scheduled &&
        after.filter((run) => run.missed).length === 1
    );
    const slowAfter = slowRuns.filter(
      ({ run }) => run.scheduled.getTime() > slowLast.getTime()
    );
    for (const { received, run } of slowAfter) {
      console.log(
        `20 s job after restart: scheduled=${run.scheduled.toISOString()} missed=${run.missed} arrived ${received - started} ms after the start`
      );
    }
    const [slowCatchUp, slowNext] = slowAfter;
    check(
      "the 20 s job catches its missed fire up at start, well before the next fire",
      slowCatchUp?.run.missed === true &&
        slowCatchUp.run.scheduled.getTime() === missedFire &&
        slowCatchUp.received - started < 2000 &&
        nextFire - slowCatchUp.received > 10_000,
      slowCatchUp === undefined
        ? "no catch-up"
        : `${nextFire - slowCatchUp.received} ms before the next fire`
    );
    check(
      "then its next fire runs from cron, once",
      slowAfter.length === 2 &&
        slowNext?.run.missed === false &&
        slowNext.run.scheduled.getTime() === nextFire
    );
  });

const leftovers = Effect.gen(function* leftovers() {
  // The jobs' memory, removed here so a failed check above does not leave it behind.
  for (const slot of [memory, slowMemory]) {
    yield* call(stateTake, slot);
  }
  check(
    "the jobs' state keys are removed",
    (yield* call(stateGet, memory)) === null &&
      (yield* call(stateGet, slowMemory)) === null
  );
  const left = yield* ourObservers;
  check(
    "no observer left once the worker stopped",
    left.length === 0,
    `${left.length} left`
  );
  const gone = yield* Effect.result(
    call(functionInfo, { function_id: job.spec.id })
  );
  check(
    "the job's function is gone too",
    gone._tag === "Failure",
    gone._tag === "Failure" ? gone.failure.message : "still registered"
  );
});

const main = Effect.gen(function* liveSchedule() {
  yield* firstProcess.pipe(Effect.scoped, Effect.provide(worker()));
  let lastBefore = new Date(0);
  for (const run of runs) {
    if (!run.manual && run.scheduled > lastBefore) {
      lastBefore = run.scheduled;
    }
  }
  const slowLast = slowRuns.at(-1)?.run.scheduled ?? new Date(0);
  // Down across the 20 s job's next fire, back 3 s after it.
  const down = Math.max(0, slowLast.getTime() + 23_000 - Date.now());
  console.log(
    `worker stopped after the fires at ${lastBefore.toISOString()} (2 s) and ${slowLast.toISOString()} (20 s); down for ${down} ms`
  );
  yield* Effect.sleep(down);
  yield* secondProcess(lastBefore, slowLast).pipe(
    Effect.scoped,
    Effect.provide(worker())
  );
}).pipe(
  Effect.ensuring(
    leftovers.pipe(
      Effect.provide(worker(`${workerName}-check`)),
      Effect.catchCause((cause) =>
        Effect.sync(() => {
          console.error(cause);
          failures.push("the cleanup failed");
        })
      )
    )
  )
);

const exit = await Effect.runPromiseExit(main);
if (Exit.isFailure(exit)) {
  console.error(exit.cause);
  failures.push("the script failed");
}
console.log(
  failures.length === 0 ? "all checks passed" : `${failures.length} failed`
);
process.exit(failures.length === 0 ? 0 : 1);
