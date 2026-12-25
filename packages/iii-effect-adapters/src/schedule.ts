// A job the engine runs on a cron: a served function observing `cron::on-tick`, so each run is an
// invocation with a wide event and a trace. Only the engine's delivery runs it: a call by hand runs
// the job only where the job allows it.
import {
  Clock,
  Cron,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import {
  CurrentInvocation,
  defineFunction,
  EvlogLogger,
  implement,
  observe,
  serve,
} from "iii-effect";
import type { WireSchema } from "iii-effect/contract";

import {
  isFire,
  resolveCron,
  toIIIExpression,
  withCron,
} from "./cron-expression.ts";

export {
  cronForInterval,
  declaredCron,
  IntervalNotExpressible,
  isFire,
  toIIIExpression,
} from "./cron-expression.ts";
export type { Conversion } from "./cron-expression.ts";

/** One fire, as the cron worker sends it: RFC 3339 times in UTC, the scheduled one in whole seconds. */
export const Tick = Schema.Struct({
  actual_time: Schema.String,
  expression: Schema.String,
  scheduled_time: Schema.String,
});

/**
 * What a job's function takes: the observer's envelope with the tick as `input`; `{}` to run now,
 * where the job allows a run by hand.
 */
export const RunInput = Schema.Struct({
  input: Schema.optionalKey(Tick),
});

// Every reason a run is skipped, so the function's output lists them.
const SkipReason = Schema.Literals([
  "previous run still running",
  "duplicate tick",
  "not a fire of the Cron",
  "not delivered",
]);

/** Whether the job ran, for which scheduled time, and why it was skipped. */
export const RunOutput = Schema.Struct({
  ran: Schema.Boolean,
  scheduled: Schema.String,
  skipped: Schema.optionalKey(SkipReason),
});

/** What a run knows about itself. */
export interface Run {
  /** The fire's scheduled time; now for a run by hand. */
  readonly scheduled: Date;
  /** When cron fired the tick; absent for a run by hand. */
  readonly actual?: Date;
  readonly manual: boolean;
}

export interface ScheduleOptions<E> {
  /** The job's function id, `<worker>::<job>`. Its observer's id is `<id>@cron::on-tick`. */
  readonly id: string;
  /** A Cron, or a 5- or 6-field cron string in UTC. A Cron without a zone runs in UTC too. */
  readonly cron: Cron.Cron | string;
  readonly description: string;
  /** The typed failures of the job, as for any function. */
  readonly error?: WireSchema<E>;
  /**
   * A fire or a run by hand while the last run still runs: `"skip"` it (default; in this process,
   * which is enough since one worker hosts a function), or `"allow"` both to run.
   */
  readonly overlap?: "skip" | "allow";
  /**
   * A call of the job's function with `{}`, a run by hand. Refused by default (`skipped: "not
   * delivered"`): anyone who can reach the function could run the job at will, an agent among
   * them. `"allow"` runs it, for a job an early run of which is harmless (a cache refresh).
   */
  readonly manual?: "refuse" | "allow";
  /**
   * The job's mark, as any contract's: it changes only the person's own things or the worker's own
   * state, and reaches nobody. The one mark a job can carry, since no person is there at a tick to
   * approve anything.
   */
  readonly onBehalf?: "nobody_else";
}

// Ticks remembered against a stray observer; a duplicate arrives within milliseconds.
const REMEMBERED = 64;

const firstSight = (seen: Ref.Ref<readonly number[]>, at: number) =>
  Ref.modify(seen, (times): readonly [boolean, readonly number[]] =>
    times.includes(at)
      ? [false, times]
      : [true, [...times.slice(1 - REMEMBERED), at]]
  );

/**
 * A job the engine runs on `cron`. `layer` serves the function `id` and observes `cron::on-tick`
 * with the observer id `<id>@cron::on-tick` while it lives; each fire is one invocation, with
 * `cron.{expression, scheduled, actual, manual, skipped}` on its wide event, and calling the
 * function with `{}` runs the job now where it allows a run by hand (`manual: "allow"`). A tick runs
 * only when the engine delivered it to this observer; anything else is skipped as `"not delivered"`.
 *
 * A second copy of the job under another worker name fails to start (`OBSERVER_ID_CONFLICT`), and so
 * does a new name within ~30 s of a crash; the same name takes the observer over at once. Ticks for a
 * scheduled time already seen (an observer set up by hand) are skipped as `"duplicate tick"`.
 *
 * Fires nobody observed (the worker, the cron worker or the engine was down) are lost: cron keeps
 * nothing of them. A schedule that must make up for missed fires, or queue, is one of iii's saved
 * schedules (`cron::schedules::create`).
 */
export const schedule = <E = never, R = never>(
  options: ScheduleOptions<E>,
  run: (run: Run) => Effect.Effect<void, E, R>
) => {
  const cron = resolveCron(options.cron);
  const conversion = toIIIExpression(cron);
  const superset = Cron.parseUnsafe(conversion.expression, "UTC");
  const spec = defineFunction({
    description: withCron(options.description, cron, conversion.expression),
    id: options.id,
    input: RunInput,
    output: RunOutput,
    onBehalf: options.onBehalf,
    ...(options.error === undefined ? {} : { error: options.error }),
    // Without runs by hand, only what its own observer delivers runs the job.
    callerBound: options.manual === "allow" ? undefined : true,
  });
  // The observer this layer sets up: the engine gives its id to no other connection, and only the
  // cron worker sends activations of it, so a run whose invocation names it is a fire the engine
  // delivered. No caller can name it.
  const observerId = `${options.id}@cron::on-tick`;
  const layer = Layer.unwrap(
    Effect.gen(function* scheduleLayer() {
      const running = yield* Semaphore.make(1);
      const seen = yield* Ref.make<readonly number[]>([]);
      const handler = ({ input: tick }: typeof RunInput.Type) =>
        Effect.gen(function* runJob() {
          const log = yield* EvlogLogger;
          const now = new Date(yield* Clock.currentTimeMillis);
          const scheduled =
            tick === undefined ? now : new Date(tick.scheduled_time);
          log.set({
            cron: {
              ...(tick === undefined ? {} : { actual: tick.actual_time }),
              expression: conversion.expression,
              manual: tick === undefined,
              scheduled: scheduled.toISOString(),
            },
          });
          const skip = (skipped: typeof SkipReason.Type) => {
            log.set({ cron: { skipped } });
            return { ran: false, scheduled: scheduled.toISOString(), skipped };
          };
          // A tick counts only when the engine delivered it, its invocation naming the job's own
          // observer; a run by hand only where the job allows one.
          const delivered = (yield* CurrentInvocation)?.observer === observerId;
          const byHand = tick === undefined && options.manual === "allow";
          if (!delivered && !byHand) {
            return skip("not delivered");
          }
          if (tick !== undefined) {
            if (!(yield* firstSight(seen, scheduled.getTime()))) {
              return skip("duplicate tick");
            }
            if (!conversion.exact && !isFire(cron, superset, scheduled)) {
              return skip("not a fire of the Cron");
            }
          }
          const fire = Effect.suspend(() =>
            run({
              ...(tick === undefined
                ? {}
                : { actual: new Date(tick.actual_time) }),
              manual: tick === undefined,
              scheduled,
            })
          ).pipe(Effect.as({ ran: true, scheduled: scheduled.toISOString() }));
          if (options.overlap === "allow") {
            return yield* fire;
          }
          return Option.getOrElse(
            yield* Semaphore.withPermitsIfAvailable(running, 1)(fire),
            () => skip("previous run still running")
          );
        });
      // Served before it observes, so the first tick finds the function.
      return Layer.effectDiscard(
        observe(
          {
            args: { expression: conversion.expression },
            function_id: "cron::on-tick",
          },
          spec.id,
          { id: observerId }
        )
      ).pipe(Layer.provideMerge(serve(implement(spec, handler))));
    })
  );
  return { conversion, layer, spec };
};
