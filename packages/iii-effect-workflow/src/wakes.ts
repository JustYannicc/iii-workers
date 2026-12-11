// Wakes: a completed deferred, a fired clock or an explicit resume reaches its run. Each writes
// the run row before anything else, so a crash at any point leaves nothing or a row a sweep finds.
import { Effect, Exit, Fiber, Option } from "effect";
import { WorkflowEngine } from "effect/workflow";
import type { CallFailed } from "iii-effect/contract";

import type { Inflight } from "./inflight.ts";
import type { Journal } from "./journal.ts";
import { tables } from "./records.ts";
import type { ClockRow, Slots, WakeMode } from "./records.ts";
import { InterruptSignal } from "./runs.ts";
import type { Runs } from "./runs.ts";

/** A deferred's exit, as `WorkflowEngine.Encoded.deferredDone` receives it. */
export interface Completion {
  readonly workflowName: string;
  readonly executionId: string;
  readonly deferredName: string;
  readonly exit: Exit.Exit<unknown, unknown>;
}

/** The wake paths of one engine. */
export const makeWakes = (options: {
  readonly journal: Journal;
  readonly slots: Slots;
  readonly inflight: Inflight;
  readonly runs: Runs;
}) => {
  const { inflight, journal, runs, slots } = options;

  /** Record a deferred's exit (first write wins) and wake the run waiting on it. */
  const completeDeferred = (completion: Completion, mode: WakeMode) => {
    const id = completion.executionId;
    return inflight.holding(
      id,
      Effect.gen(function* recordCompletion() {
        const wrote = yield* runs.requestRun(id, completion.workflowName, mode);
        const first = Option.isNone(
          yield* journal.create(
            tables.steps,
            slots.deferred(id, completion.deferredName),
            { exit: completion.exit }
          )
        );
        // A repeated completion consumes only a row it wrote itself; a row that was there
        // already has a wake of its own on the way.
        if (!first && !wrote) {
          return;
        }
        const interrupt = completion.deferredName === InterruptSignal;
        const inFlight = inflight.runs.get(id);
        if (first && inFlight !== undefined && interrupt) {
          inFlight.interruptRequested = true;
        }
        // The signal is recorded now, by this call or an earlier one, so the run need not read it.
        const wake = inflight.deferredState
          .deferredDone(id, completion.deferredName)
          .pipe(Effect.andThen(runs.startRun(id, mode, interrupt)));
        const self = yield* Effect.serviceOption(
          WorkflowEngine.WorkflowInstance
        );
        if (Option.isNone(self) || self.value.executionId !== id) {
          yield* wake;
          return;
        }
        // A run completing its own deferred cannot wait for its own cleanup.
        yield* Effect.forkIn(
          inflight.holding(
            id,
            wake.pipe(
              Effect.catchTag("CallFailed", (failed) =>
                inflight.detached(
                  Effect.logWarning(
                    "workflow wake failed; a sweep replays it",
                    failed
                  )
                )
              )
            )
          ),
          inflight.runScope
        );
      })
    );
  };

  /** Fire a durable clock: complete its deferred, then forget the clock. */
  const fireClock = (row: ClockRow) =>
    completeDeferred(
      {
        deferredName: row.deferredName,
        executionId: row.id,
        exit: Exit.void,
        workflowName: row.workflow,
      },
      "automatic"
    ).pipe(Effect.andThen(journal.remove(slots.clock(row.id, row.name))));

  /**
   * The journal stayed down. Inside a run, end it without a result: its run row stays and a
   * sweep replays it, so an outage never becomes the workflow's failure. Outside a run the
   * failure is a defect of the caller's own function.
   */
  const orAbandon = <A, R>(effect: Effect.Effect<A, CallFailed, R>) =>
    effect.pipe(
      Effect.catchTag("CallFailed", (failed) =>
        Effect.gen(function* abandonRun() {
          const instance = yield* Effect.serviceOption(
            WorkflowEngine.WorkflowInstance
          );
          const run = Option.isSome(instance)
            ? inflight.runs.get(instance.value.executionId)
            : undefined;
          if (run === undefined) {
            return yield* Effect.die(failed);
          }
          yield* inflight.detached(
            Effect.logWarning(
              "workflow journal unavailable; the run stops and a sweep replays it",
              failed
            )
          );
          run.journalError = failed;
          run.instance.abandoned = true;
          if (run.fiber !== undefined) {
            yield* Effect.forkIn(Fiber.interrupt(run.fiber), inflight.runScope);
          }
          return yield* Effect.interrupt;
        })
      )
    );

  return {
    completeDeferred,
    fireClock,
    orAbandon,
    /** Ask for a run and start it: the first run of an execution, or an explicit `resume`. */
    wake: runs.wake,
  };
};
