// Deleting what the journal keeps of an execution that has ended, when its worker asks.
import { Clock, Context, Effect, Option } from "effect";
import type { CallFailed } from "iii-effect/contract";

import type { Inflight } from "./inflight.ts";
import type { Journal } from "./journal.ts";
import { isComplete, tables } from "./records.ts";
import type { Slots } from "./records.ts";
import { InterruptSignal } from "./runs.ts";

/**
 * The names a workflow gave its steps. The journal of a private scope cannot list its keys, so the
 * worker says them: a step left out keeps its record, which is logged.
 */
export interface StepNames {
  readonly activities?: readonly string[];
  /** The names of its `DurableClock.sleep`s. */
  readonly clocks?: readonly string[];
  /** The names of its own `DurableDeferred`s. */
  readonly deferreds?: readonly string[];
}

/** Deletes the history of executions that have ended. Provided by the engine's `layer`. */
export class History extends Context.Service<
  History,
  {
    /**
     * Deletes every record of an execution that has ended, and says whether they are gone: false,
     * with nothing deleted, while it has not ended or is still being settled. Safe to ask again,
     * after a crash in the middle too. Executing the same payload afterwards starts it anew, so
     * ask only once nobody will.
     */
    readonly forget: (
      executionId: string,
      steps: StepNames
    ) => Effect.Effect<boolean, CallFailed>;
  }
>()("iii-effect-workflow/History") {}

export const makeHistory = (options: {
  readonly journal: Journal;
  readonly slots: Slots;
  readonly inflight: Inflight;
}): History["Service"] => {
  const { inflight, journal, slots } = options;

  const removeAttempts = (id: string, name: string) =>
    Effect.gen(function* removeEachAttempt() {
      for (let attempt = 1; ; attempt += 1) {
        const slot = slots.activity(id, name, attempt);
        if (Option.isNone(yield* journal.get(tables.steps, slot))) {
          return;
        }
        yield* journal.remove(slot);
      }
    });

  return {
    forget: (id, steps) =>
      Effect.gen(function* forgetExecution() {
        const execution = yield* journal.get(
          tables.executions,
          slots.execution(id)
        );
        if (Option.isSome(execution) && !isComplete(execution.value.result)) {
          return false;
        }
        const pending = yield* journal.list(tables.attention, slots.attention);
        const now = yield* Clock.currentTimeMillis;
        // A run row is a run still settling or a wake on its way; a parent row, a parent that has
        // not been told yet and reads this result when it is; a due clock, one a sweep is firing.
        const awaited = pending.some(
          (row) =>
            (row.kind === "run" && row.id === id) ||
            (row.kind === "clock" && row.id === id && row.wakeUp <= now) ||
            (row.kind === "parent" && row.child === id)
        );
        if (awaited || inflight.runs.has(id)) {
          return false;
        }
        // A clock it was interrupted before: one that fired later would write its deferred again.
        for (const row of pending) {
          if (row.kind === "clock" && row.id === id) {
            yield* journal.remove(slots.clock(id, row.name));
          }
        }
        for (const name of steps.activities ?? []) {
          yield* removeAttempts(id, name);
        }
        const deferreds = [
          InterruptSignal,
          ...(steps.clocks ?? []).map((name) => `DurableClock/${name}`),
          ...(steps.deferreds ?? []),
        ];
        for (const name of deferreds) {
          yield* journal.remove(slots.deferred(id, name));
        }
        const left = yield* journal.list(tables.steps, slots.ofExecution(id));
        if (left.length > 0) {
          yield* Effect.logWarning(
            `${left.length} step records of workflow execution ${id} stay: their names were not given`
          );
        }
        // The execution's own record last: until it is gone, asking again finds the rest.
        yield* journal.remove(slots.execution(id));
        return true;
      }),
  };
};
