// What makes the journal's wakes durable: a sweep, called on a cron tick or by a clock's timer,
// that fires due clocks and replays what a dead process left. Every wake runs inside one.
import { Cause, Clock, Effect, FiberMap, Layer, Queue, Schema } from "effect";
import {
  defineFunction,
  EvlogLogger,
  implement,
  observe,
  serve,
} from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import type { Inflight } from "./inflight.ts";
import type { Journal } from "./journal.ts";
import { tables } from "./records.ts";
import type { ClockRow, Slots, WakeMode } from "./records.ts";
import type { Runs } from "./runs.ts";

const SweepCounts = Schema.Struct({
  clocks: Schema.Int.annotate({ description: "Clocks fired" }),
  parents: Schema.Int.annotate({
    description: "Parents woken by a completed child",
  }),
  runs: Schema.Int.annotate({ description: "Runs started or replayed" }),
  stuck: Schema.Int.annotate({
    description: "Runs skipped because the journal kept cutting them short",
  }),
});
type Counts = typeof SweepCounts.Type;

/**
 * The one function the engine registers on its worker, `<worker>::workflow::sweep`. Calling it
 * recovers at once instead of at the next tick.
 */
export const sweepFunction = (worker: string) =>
  defineFunction({
    description:
      "Fire due workflow clocks, replay runs a stopped process left, and wake the parents of completed children. Called on a cron tick and by the worker's own clocks; safe to call any time.",
    id: `${worker}::workflow::sweep`,
    // A cron tick's fields are not needed; a clock's timer names its clock for the wide event.
    input: Schema.Struct({
      clock: Schema.optionalKey(
        Schema.String.annotate({ description: "The clock whose deadline came" })
      ),
    }),
    output: SweepCounts,
    takesMore: "The engine adds its own fields to what an observer gets.",
  });

/** The name a clock's timer goes by. */
export const clockName = (row: ClockRow) => `${row.id}/${row.name}`;

/**
 * One timer per clock, armed at most once; at the deadline it calls `wake`. Timers are forked
 * from a fiber of their own, not from the run that armed them, so what `wake` does belongs to
 * no invocation and starts a trace of its own.
 */
export const makeTimers = (
  wake: (row: ClockRow) => Effect.Effect<void, CallFailed>
) =>
  Effect.gen(function* buildTimers() {
    const timers = yield* FiberMap.make<string>();
    const requests = yield* Queue.unbounded<ClockRow>();
    const start = (row: ClockRow) =>
      Effect.gen(function* armTimer() {
        const now = yield* Clock.currentTimeMillis;
        yield* Effect.sleep(Math.max(0, row.wakeUp - now)).pipe(
          Effect.andThen(wake(row)),
          Effect.catch((error) =>
            Effect.logWarning(
              "workflow clock's sweep call failed; the next tick fires it",
              error
            )
          ),
          FiberMap.run(timers, clockName(row), { onlyIfMissing: true })
        );
      });
    yield* Queue.take(requests).pipe(
      Effect.flatMap(start),
      Effect.forever,
      Effect.forkScoped
    );
    return {
      arm: (row: ClockRow) => Queue.offer(requests, row).pipe(Effect.asVoid),
    };
  });

const none: Counts = { clocks: 0, parents: 0, runs: 0, stuck: 0 };

// One row's failure is logged and skipped; the next sweep tries it again.
const counted = (step: Effect.Effect<boolean, CallFailed>) =>
  step.pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("workflow sweep step failed", Cause.pretty(cause)).pipe(
        Effect.as(false)
      )
    )
  );

/**
 * Serve the sweep, and observe `cron::on-tick` with it unless `expression` is false. Recovery
 * after a restart is the first tick: the engine routes it to the one worker hosting the
 * function, which is the only single-owner guarantee iii gives.
 */
export const serveSweep = (options: {
  readonly worker: string;
  readonly expression: string | false;
  readonly journal: Journal;
  readonly slots: Slots;
  readonly inflight: Inflight;
  readonly runs: Runs;
  readonly fireClock: (row: ClockRow) => Effect.Effect<void, CallFailed>;
  readonly arm: (row: ClockRow) => Effect.Effect<void>;
}) =>
  Effect.gen(function* startSweeping() {
    const { inflight, journal, runs, slots } = options;
    // A sweep asked for while one runs makes that one go round again, so a clock's call that
    // lands during a cron tick's sweep is not lost and two sweeps never run at once.
    const sweeping = { again: false, now: false };

    const replay = (id: string, mode: WakeMode) =>
      Effect.gen(function* replayRun() {
        const outcome = yield* inflight.holding(id, runs.startRun(id, mode));
        // A completion for an execution that never started has nothing to wake.
        if (outcome === "missing") {
          yield* journal.remove(slots.run(id));
        }
        return outcome === "started";
      });

    const sweepOnce = Effect.gen(function* sweepAttention() {
      const now = yield* Clock.currentTimeMillis;
      const counts = { ...none };
      for (const row of yield* journal.list(
        tables.attention,
        slots.attention
      )) {
        if (row.kind === "clock" && row.wakeUp > now) {
          yield* options.arm(row);
        } else if (row.kind === "clock") {
          const fired = yield* counted(Effect.as(options.fireClock(row), true));
          counts.clocks += fired ? 1 : 0;
        } else if (row.kind === "parent") {
          // A child in flight here is not complete yet, and wakes its parents itself when it is.
          const woken =
            !inflight.runs.has(row.child) &&
            (yield* counted(runs.wakeParent(row)));
          counts.parents += woken ? 1 : 0;
        } else if (row.stuck === true) {
          counts.stuck += 1;
        } else if (
          !inflight.runs.has(row.id) &&
          inflight.registry.has(row.workflow)
        ) {
          const started = yield* counted(replay(row.id, row.mode));
          counts.runs += started ? 1 : 0;
        }
      }
      return counts;
    });

    const sweepUntilQuiet = Effect.gen(function* sweepRounds() {
      const total = { ...none };
      do {
        sweeping.again = false;
        const counts = yield* sweepOnce;
        total.clocks += counts.clocks;
        total.parents += counts.parents;
        total.runs += counts.runs;
        total.stuck = counts.stuck;
      } while (sweeping.again);
      return total;
    });

    const sweep = sweepFunction(options.worker);
    const handler = implement(sweep, ({ clock }) =>
      Effect.gen(function* sweepHandler() {
        const log = yield* EvlogLogger;
        const busy = yield* Effect.sync(() => {
          const running = sweeping.now;
          sweeping.now = true;
          sweeping.again ||= running;
          return running;
        });
        if (busy) {
          log.set({ workflow: { sweep: { clock, deferred: true } } });
          return none;
        }
        const counts = yield* sweepUntilQuiet.pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "workflow sweep failed",
              Cause.pretty(cause)
            ).pipe(Effect.as(none))
          ),
          Effect.ensuring(
            Effect.sync(() => {
              sweeping.now = false;
            })
          )
        );
        log.set({ workflow: { sweep: { ...counts, clock } } });
        return counts;
      })
    );
    yield* Layer.build(serve(handler));
    if (options.expression !== false) {
      yield* observe(
        {
          args: { expression: options.expression },
          function_id: "cron::on-tick",
        },
        sweep
      );
    }
  });
