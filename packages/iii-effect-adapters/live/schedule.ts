// Proof on the engine in III_URL: a job every 2 seconds runs from cron and by hand, refuses a
// tick a caller sends, and refuses a stray copy. Nothing is left behind.
import { Cron, Effect, Exit, Layer, Schema } from "effect";
import type { Duration } from "effect";
import { call, defineFunction, layer } from "iii-effect";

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

const runs: Run[] = [];
const job = schedule(
  {
    cron: "*/2 * * * * *",
    description: "Live check: every 2 seconds.",
    id: `${prefix}::tick`,
    manual: "allow",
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
const zoned = schedule(
  {
    cron: Cron.parseUnsafe("0 9 * * *", "America/Chicago"),
    description: "Live check: a zoned Cron.",
    id: `${prefix}::zoned`,
  },
  () => Effect.void
);
const ours = new Set([job.spec.id, weekdays.spec.id, zoned.spec.id]);

const fromCron = () => runs.filter((run) => !run.manual);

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

const whileObserving = Effect.gen(function* whileObserving() {
  yield* Layer.build(Layer.mergeAll(job.layer, weekdays.layer, zoned.layer));
  for (const each of [job, weekdays, zoned]) {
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
      "a tick a caller sends is refused",
      again.skipped === "not delivered",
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
    "engine::observers::list shows the three jobs under their stable ids",
    listed.length === 3 &&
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
});

const leftovers = Effect.gen(function* leftovers() {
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
  yield* whileObserving.pipe(Effect.scoped, Effect.provide(worker()));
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
