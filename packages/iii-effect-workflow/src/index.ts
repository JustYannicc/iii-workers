// Effect workflows that survive their worker: a WorkflowEngine whose journal is iii's state (or a
// store of the author's) and whose wakes come from a sweep on a cron tick or a clock's deadline.
import { Context, Duration, Effect, Layer } from "effect";
import type { Scope } from "effect";
import { WorkflowEngine } from "effect/workflow";
import { call } from "iii-effect";
import type { CallFailed, IIIWorker, ObserveFailed } from "iii-effect";

import { makeEngine } from "./engine.ts";
import { History, makeHistory } from "./history.ts";
import { makeStateJournal } from "./journal.ts";
import type { Journal, JournalContext } from "./journal.ts";
import { slotsOf } from "./records.ts";
import type { ClockRow } from "./records.ts";
import { clockName, serveSweep, sweepFunction } from "./sweep.ts";

// One attempt of a state call, and of a clock's call to the sweep.
const CALL_TIMEOUT = Duration.seconds(10);

export interface Options<E = never, R = never> {
  /** The worker's registry name: names the sweep function and the default journal scope. */
  readonly worker: string;
  /** Base of the journal's state scopes: `<scope>/<execution id>` and `<scope>.pending`. Default `workflow.<worker>`. */
  readonly scope?: string;
  /** Cron expression (UTC, seconds first) of the sweep, or `false` for none. Default every 10 seconds. */
  readonly sweep?: string | false;
  /**
   * `DurableClock.sleep` at or below this runs as an in-memory activity that restarts from zero
   * after a crash. Default zero: every sleep is durable, as its name says.
   */
  readonly inMemoryThreshold?: Duration.Input;
  /** How long a journal call retries a failing state worker before the step gives up. Default 1 minute. */
  readonly retryJournalFor?: Duration.Input;
  /**
   * Have the state worker write to disk before each journal write is acknowledged. On by
   * default: without it, an acknowledged write is lost silently when the state worker is
   * killed within its 5-second save interval. It claims a private state namespace for good.
   */
  readonly flush?: boolean;
  /** Runs in a row the journal cuts short before the sweep stops replaying one. Default 10. */
  readonly stuckAfter?: number;
  /**
   * Another journal, or a constructor of one, instead of iii's `state`. `flush` and
   * `retryJournalFor` are then the journal's own business.
   */
  readonly journal?:
    | Journal
    | ((context: JournalContext) => Effect.Effect<Journal, E, R>);
}

const baseOf = (options: Pick<Options, "scope" | "worker">) =>
  options.scope ?? `workflow.${options.worker}`;

/** The state scopes a workflow engine with these options writes. */
export const scopes = (options: Pick<Options, "scope" | "worker">) => {
  const slots = slotsOf(baseOf(options));
  return { attention: slots.attention, execution: slots.ofExecution };
};

/**
 * A `WorkflowEngine` that journals in iii's `state` and runs workflows in this process. It
 * serves `<worker>::workflow::sweep` and observes `cron::on-tick` with it; the first tick after
 * a restart replays what a stopped process left.
 */
export const layer = <E = never, R = never>(
  options: Options<E, R>
): Layer.Layer<
  WorkflowEngine.WorkflowEngine | History,
  CallFailed | ObserveFailed | E,
  IIIWorker | Exclude<R, Scope.Scope>
> =>
  Layer.effectContext(
    Effect.gen(function* buildEngine() {
      const base = baseOf(options);
      const context = { base, worker: options.worker };
      const given = options.journal;
      const journal: Journal =
        typeof given === "object"
          ? given
          : yield* typeof given === "function"
              ? given(context)
              : makeStateJournal({
                  ...context,
                  flush: options.flush ?? true,
                  retryFor: options.retryJournalFor ?? Duration.minutes(1),
                  timeout: CALL_TIMEOUT,
                });
      const worker = yield* Effect.context<IIIWorker>();
      const sweep = sweepFunction(options.worker);
      // A clock's deadline is a sweep invocation like a cron tick: a wide event and a trace of
      // its own. If the call fails, the next tick fires the clock.
      const wake = (row: ClockRow) =>
        call(
          sweep,
          { clock: clockName(row) },
          { dispatch: "remote", timeout: CALL_TIMEOUT }
        ).pipe(
          Effect.asVoid,
          Effect.withSpan("workflow clock", {
            attributes: { clock: clockName(row), workflow: row.workflow },
            root: true,
          }),
          Effect.provide(worker)
        );
      const slots = slotsOf(base);
      const built = yield* makeEngine({
        inMemoryThreshold: Duration.fromInputUnsafe(
          options.inMemoryThreshold ?? Duration.zero
        ),
        journal,
        slots,
        stuckAfter: options.stuckAfter ?? 10,
        wake,
      });
      yield* serveSweep({
        arm: built.arm,
        expression: options.sweep ?? "*/10 * * * * *",
        fireClock: built.wakes.fireClock,
        inflight: built.inflight,
        journal,
        runs: built.runs,
        slots,
        worker: options.worker,
      });
      return Context.make(WorkflowEngine.WorkflowEngine, built.engine).pipe(
        Context.add(
          History,
          makeHistory({ inflight: built.inflight, journal, slots })
        )
      );
    })
  );

export { History } from "./history.ts";
export type { Forgotten, StepNames } from "./history.ts";
export { sweepFunction } from "./sweep.ts";
export type { Journal, JournalContext } from "./journal.ts";
export { tables } from "./records.ts";
export type {
  ClockRow,
  Execution,
  ParentRow,
  RunRow,
  Slot,
  Step,
  Table,
  Tables,
} from "./records.ts";
