// A job the engine runs on a cron: a served function observing `cron::on-tick`, so each run is an
// invocation with a wide event and a trace. Only the engine's delivery runs it: a call by hand runs
// the job only where the job allows it.
import {
  Clock,
  Cron,
  DateTime,
  Duration,
  Effect,
  Exit,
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
import type { Invocation } from "iii-effect";
import type { WireSchema } from "iii-effect/contract";

import { isFire, resolveCron, toIIIExpression } from "./cron-expression.ts";
import { checkEvery, claimFire, makeMissed } from "./schedule-missed.ts";
import type { Missed } from "./schedule-missed.ts";
import { makeOwed } from "./schedule-owed.ts";

export {
  cronForInterval,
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
 * where the job allows a run by hand;
 * `{ catchUp: true }` to run the latest missed fire if there is one (`missed: { run: "once" }`).
 */
export const RunInput = Schema.Struct({
  catchUp: Schema.optionalKey(Schema.Boolean),
  input: Schema.optionalKey(Tick),
});

// Every reason a run is skipped, so the function's output lists them.
const SkipReason = Schema.Literals([
  "previous run still running",
  "missed is not set",
  "duplicate tick",
  "not a fire of the Cron",
  "claimed by another copy",
  "already handled",
  "nothing missed",
  "state unavailable",
  "a waiting catch-up runs it",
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
  /** The fire's scheduled time; now for a run by hand; the latest missed fire for a catch-up. */
  readonly scheduled: Date;
  /** When cron fired the tick; absent for a run by hand. */
  readonly actual?: Date;
  readonly manual: boolean;
  /** A catch-up run for fires missed while the job was not observing (`missed: { run: "once" }`). */
  readonly missed: boolean;
}

/** A key in a state scope; the key defaults to the job's id. */
export interface Slot {
  readonly scope: string;
  readonly key?: string;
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
   * A fire or a run by hand while the last run still runs:
   * - `"skip"` (default): skipped in this process, which is enough since one worker hosts a function;
   * - `"allow"`: both run;
   * - `"queue"`: the engine holds fires (`max_in_flight: 1`) and runs them back to back. Measured on
   *   iii 0.27, a 3 s job every 2 s started 1 s, 2 s, 3 s late: the lag grows by the overrun on every
   *   run, without bound, until the observer's queue (1024) drops fires as `OVERFLOW`. A run by hand
   *   is not held.
   */
  readonly overlap?: "skip" | "allow" | "queue";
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
  /**
   * For copies of the job in other namespaces, which each observe the same ticks: each fire is claimed
   * with `state::compare-and-set` in this slot, and only the winner runs.
   */
  readonly claim?: Slot;
  /**
   * Fires nobody observed (the worker, the cron worker or the engine was down): `"skip"` them
   * (default), or run once for all of them, remembering the last fire handled in this slot. See
   * `schedule` for when.
   */
  readonly missed?: "skip" | MissedOnce;
}

/** `missed: { run: "once", scope }`: where the last fire handled is kept, and how often to look. */
export interface MissedOnce extends Slot {
  readonly run: "once";
  /** How often the running job looks for a missed fire (default 1 minute). */
  readonly every?: Duration.Input;
  /**
   * How old a fire must be to count as missed while the job observes, so a check does not race its
   * tick (default 5 s). Fires from before the observer became active count at once.
   */
  readonly grace?: Duration.Input;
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
 * Whether a run may go on. A tick counts only when the engine delivered it, its invocation naming
 * the job's own observer; a run by hand only where the job allows one. A catch-up stays open to
 * any caller: it runs only a fire the record says was missed, which the next check would run
 * anyway.
 */
const mayRun = (run: {
  readonly allowManual: boolean;
  readonly catchingUp: boolean;
  readonly invocation: Invocation | undefined;
  readonly observerId: string;
  readonly ticked: boolean;
}) => {
  if (run.invocation?.observer === run.observerId) {
    return true;
  }
  if (run.ticked) {
    return false;
  }
  return run.catchingUp || run.allowManual;
};

const zoneOf = (cron: Cron.Cron) =>
  Option.match(cron.tz, {
    onNone: () => "UTC",
    onSome: DateTime.zoneToString,
  });

/**
 * A job the engine runs on `cron`. `layer` serves the function `id` and observes `cron::on-tick`
 * with the observer id `<id>@cron::on-tick` while it lives; each fire is one invocation, with
 * `cron.{expression, scheduled, actual, manual, skipped, missed}` on its wide event, and calling the
 * function with `{}` runs the job now where it allows a run by hand (`manual: "allow"`). A tick runs
 * only when the engine delivered it to this observer; anything else is skipped as `"not delivered"`.
 *
 * A second copy of the job under another worker name fails to start (`OBSERVER_ID_CONFLICT`), and so
 * does a new name within ~30 s of a crash; the same name takes the observer over at once. Ticks for a
 * scheduled time already seen (an observer set up by hand) are skipped as `"duplicate tick"`.
 *
 * With `missed: { run: "once", scope }`, the last fire handled is kept in state, moved forward by
 * compare-and-set before the run. A fire is missed when the Cron (Effect's `Cron.next`, zone and DST
 * included) had it after the recorded one and no tick can still come for it: it is more than `grace`
 * (5 s) old, or older than the moment this layer's observer became active. The job runs once,
 * with `missed: true` and the latest missed fire, as an invocation of its own function with
 * `{ catchUp: true }` and `cron.missed.{count, first}` on its wide event:
 * - when the layer starts, once the observer is active: a worker back from a crash or a deploy
 *   catches up within a second;
 * - every `every` (1 minute) while it runs: a worker that only reconnected after an engine restart
 *   catches up within that; a failed check (engine away) is logged at debug and tried next round;
 * - on a tick that finds fires missed before it, first, then the tick's own run.
 * A check that finds nothing answers `skipped: "nothing missed"` and writes nothing; the very first
 * fire has nothing to compare with. A tick at or before the record (a catch-up ran it) is skipped as
 * `"already handled"`, so each fire runs once. In `"skip"` mode a tick's own fire that meets a
 * running run is skipped and counts as handled, but a missed fire, whether a check or a tick
 * claimed it, is owed: it runs after the run in progress, though a tick that takes the freed gate
 * first runs before it. Only one catch-up is ever owed; claims made while it waits move it to the
 * latest fire, and a check that made one answers `skipped: "a waiting catch-up runs it"`. A check
 * holds the run gate only while its catch-up runs, never while it looks or claims. With `"queue"`,
 * a tick the engine holds longer than `grace` is run by the check (the tick then skips). The record
 * is written before the run: a crash during it does not run it again, and a catch-up still waiting
 * for a run when the worker shuts down is lost. But the state worker saves every 5 s, so a hard
 * kill of it can roll the record back and run a fire twice. An unreadable record counts as none
 * (one warning). When state cannot be reached the fire runs without catching up, with
 * `cron.missed_error`. `claim` and `missed` need different slots. Without `missed`, fires nobody
 * observed are lost: cron keeps nothing on disk. A claim or record whose answer was lost
 * (`TIMEOUT`) is read back once: a claim counts as won when it holds its own id, a record as
 * written when it holds exactly the fire it wrote, so another run recording that same fire at that
 * moment is taken for it and the fire runs twice. If that read fails too, the claim fails the fire.
 * A claim that lands only after that read is still found by its id; a record that lands only after
 * it is taken for another run's, and the fires it covers do not run.
 *
 * The check compares this process's clock with the times the cron worker sends: a worker whose clock
 * runs more than `grace` ahead of the engine host's claims fires that have not happened there yet,
 * runs the latest of them early as a catch-up, and their ticks then skip as `"already handled"`
 * (on a test clock 30 s ahead, a per-second job ran one catch-up for 24 fires). Keep the clocks in
 * sync, or raise `grace` above the skew.
 */
export const schedule = <E = never, R = never>(
  options: ScheduleOptions<E>,
  run: (run: Run) => Effect.Effect<void, E, R>
) => {
  const cron = resolveCron(options.cron);
  const conversion = toIIIExpression(cron);
  const superset = Cron.parseUnsafe(conversion.expression, "UTC");
  const { claim, missed } = options;
  const slotKey = (slot: Slot) => slot.key ?? options.id;
  // The claim writes the fire's time where `missed` would read the last one handled: nothing would
  // ever look missed.
  if (
    claim !== undefined &&
    missed !== undefined &&
    missed !== "skip" &&
    claim.scope === missed.scope &&
    slotKey(claim) === slotKey(missed)
  ) {
    throw new Error(
      `${options.id}: claim and missed need different state slots; give one of them its own key`
    );
  }
  // A zero interval checks in a tight loop; a negative grace would claim fires still to come.
  if (
    missed !== undefined &&
    missed !== "skip" &&
    (!(Duration.toMillis(missed.every ?? "1 minute") > 0) ||
      !(Duration.toMillis(missed.grace ?? 0) >= 0))
  ) {
    throw new Error(
      `${options.id}: missed.every must be positive and missed.grace not negative`
    );
  }
  const spec = defineFunction({
    description: `${options.description} (cron ${Cron.format(cron, { includeSeconds: true })} ${zoneOf(cron)}; observes ${conversion.expression} UTC)`,
    id: options.id,
    input: RunInput,
    output: RunOutput,
    onBehalf: options.onBehalf,
    ...(options.error === undefined ? {} : { error: options.error }),
  });
  const once = missed === undefined || missed === "skip" ? undefined : missed;
  // The observer this layer sets up: the engine gives its id to no other connection, and only the
  // cron worker sends activations of it, so a run whose invocation names it is a fire the engine
  // delivered. No caller can name it.
  const observerId = `${options.id}@cron::on-tick`;
  const runMissed = (scheduled: Date, actual?: Date) =>
    run({
      ...(actual === undefined ? {} : { actual }),
      manual: false,
      missed: true,
      scheduled,
    });
  const layer = Layer.unwrap(
    Effect.gen(function* scheduleLayer() {
      const running = yield* Semaphore.make(1);
      const owed = yield* makeOwed(running);
      const skipMode =
        options.overlap !== "allow" && options.overlap !== "queue";
      // Runs a claimed missed fire now, or in "skip" mode once no run holds the gate. Answers the
      // fire it ran, if it ran one.
      const owe = (latest: Date, actual?: Date) =>
        skipMode
          ? owed.owe(latest, (at) => runMissed(at, actual))
          : runMissed(latest, actual).pipe(Effect.as(Option.some(latest)));
      // Runs a tick's fires unless a run holds the gate in "skip" mode; then the tick's own fire
      // is skipped and the missed fire it found is owed, run by this tick if it is the one to wait.
      const gated = <E2, R2>(
        fires: Effect.Effect<typeof RunOutput.Type, E2, R2>,
        caughtUp: Missed | undefined,
        actual: Date | undefined
      ) =>
        Effect.gen(function* gate() {
          if (!skipMode) {
            return Option.some(yield* fires);
          }
          const ran = yield* Semaphore.withPermitsIfAvailable(
            running,
            1
          )(fires);
          if (Option.isSome(ran) || caughtUp === undefined) {
            return ran;
          }
          const due = yield* owe(caughtUp.latest, actual);
          if (Option.isNone(due)) {
            return Option.none();
          }
          // The event keeps the tick's own time, skipped; the answer is the catch-up it ran.
          const at = due.value.toISOString();
          (yield* EvlogLogger).set({
            cron: { caught_up: at, skipped: "previous run still running" },
          });
          return Option.some({ ran: true, scheduled: at });
        });
      const seen = yield* Ref.make<readonly number[]>([]);
      // When the observer became active; no tick can come for a fire before it.
      const observed = yield* Ref.make(0);
      const missing =
        once === undefined
          ? undefined
          : yield* makeMissed(
              cron,
              { key: slotKey(once), scope: once.scope },
              once.grace
            );
      const handler = ({
        catchUp: checking,
        input: tick,
      }: typeof RunInput.Type) =>
        Effect.gen(function* runJob() {
          const log = yield* EvlogLogger;
          const now = new Date(yield* Clock.currentTimeMillis);
          const scheduled =
            tick === undefined ? now : new Date(tick.scheduled_time);
          log.set({
            cron: {
              ...(tick === undefined ? {} : { actual: tick.actual_time }),
              ...(tick === undefined && checking === true
                ? { catch_up: true }
                : {}),
              expression: conversion.expression,
              manual: tick === undefined,
              scheduled: scheduled.toISOString(),
            },
          });
          const skip = (skipped: typeof SkipReason.Type) => {
            log.set({ cron: { skipped } });
            return { ran: false, scheduled: scheduled.toISOString(), skipped };
          };
          const invocation = yield* CurrentInvocation;
          if (
            !mayRun({
              allowManual: options.manual === "allow",
              catchingUp: checking === true,
              invocation,
              observerId,
              ticked: tick !== undefined,
            })
          ) {
            return skip("not delivered");
          }
          if (tick === undefined && checking === true) {
            if (missing === undefined) {
              return skip("missed is not set");
            }
            // Claimed outside the run gate: a tick that arrives while a check is still looking or
            // claiming must not be skipped for it.
            const lost = yield* missing.onCheck(now, yield* Ref.get(observed));
            if (typeof lost === "string") {
              return skip(lost);
            }
            const at = lost.latest.toISOString();
            log.set({ cron: { scheduled: at } });
            const ran = yield* owe(lost.latest);
            if (Option.isNone(ran)) {
              return { ...skip("a waiting catch-up runs it"), scheduled: at };
            }
            // A later claim may have moved what was owed past this one's while it waited.
            const latest = ran.value.toISOString();
            log.set({ cron: { scheduled: latest } });
            return { ran: true, scheduled: latest };
          }
          let caughtUp: Missed | undefined;
          if (tick !== undefined) {
            if (!(yield* firstSight(seen, scheduled.getTime()))) {
              return skip("duplicate tick");
            }
            if (!conversion.exact && !isFire(cron, superset, scheduled)) {
              return skip("not a fire of the Cron");
            }
            // An unreachable state worker fails the run loudly instead of skipping it quietly.
            if (
              claim !== undefined &&
              !(yield* claimFire(
                { key: slotKey(claim), scope: claim.scope },
                scheduled
              ).pipe(Effect.orDie))
            ) {
              return skip("claimed by another copy");
            }
            if (missing !== undefined) {
              const found = yield* missing.onTick(scheduled);
              if (found === "handled") {
                return skip("already handled");
              }
              caughtUp = found;
            }
          }
          const actual: { readonly actual?: Date } =
            tick === undefined ? {} : { actual: new Date(tick.actual_time) };
          const fires = Effect.gen(function* runFires() {
            // A failed catch-up still lets this fire run, then fails the invocation.
            const catchUp =
              caughtUp === undefined
                ? Exit.void
                : yield* Effect.exit(
                    run({
                      ...actual,
                      manual: false,
                      missed: true,
                      scheduled: caughtUp.latest,
                    })
                  );
            yield* run({
              ...actual,
              manual: tick === undefined,
              missed: false,
              scheduled,
            });
            yield* catchUp;
            return { ran: true, scheduled: scheduled.toISOString() };
          });
          return Option.getOrElse(
            yield* gated(fires, caughtUp, actual.actual),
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
          {
            id: observerId,
            ...(options.overlap === "queue" ? { max_in_flight: 1 } : {}),
          }
        ).pipe(
          Effect.andThen(Clock.currentTimeMillis),
          Effect.flatMap((now) => Ref.set(observed, now)),
          Effect.andThen(
            once === undefined
              ? Effect.void
              : checkEvery(spec, { catchUp: true }, once.every)
          )
        )
      ).pipe(Layer.provideMerge(serve(implement(spec, handler))));
    })
  );
  return { conversion, layer, spec };
};
