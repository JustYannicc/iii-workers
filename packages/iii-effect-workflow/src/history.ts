// Deleting what the journal keeps of an execution that has ended, when its worker asks.
import { Clock, Context, Effect, Option, Schema } from "effect";
import type { CallFailed } from "iii-effect/contract";

import type { Inflight } from "./inflight.ts";
import type { Journal } from "./journal.ts";
import { isComplete, tables } from "./records.ts";
import type { Slots, Table } from "./records.ts";
import { InterruptSignal } from "./runs.ts";

/**
 * The names a workflow gave its steps. The journal of a private scope cannot list its keys, so the
 * worker says them: with one left out nothing is said to be gone, and it is logged.
 */
export interface StepNames {
  readonly activities?: readonly string[];
  /** The names of its `DurableClock.sleep`s. */
  readonly clocks?: readonly string[];
  /** The names of its own `DurableDeferred`s. */
  readonly deferreds?: readonly string[];
}

/**
 * What became of asking to delete an execution's history: `gone`, every record of it; `not_ended`,
 * nothing deleted, as it has not ended or is still being settled; `steps_left`, a step whose name
 * was not given keeps its record, and the execution its own, until asked with every name.
 */
export type Forgotten = "gone" | "not_ended" | "steps_left";

/** The history of executions: what is under way, and deleting what ended. From the engine's `layer`. */
export class History extends Context.Service<
  History,
  {
    /**
     * Deletes the records of an execution that has ended. Safe to ask again, after a crash in the
     * middle too. Executing the same payload afterwards starts it anew, so ask only once nobody will.
     */
    readonly forget: (
      executionId: string,
      steps: StepNames
    ) => Effect.Effect<Forgotten, CallFailed>;
    /** Whether a run of it is in flight, or a sweep will start one: something will still happen. */
    readonly isRunning: (
      executionId: string
    ) => Effect.Effect<boolean, CallFailed>;
    /**
     * Whether its first run began, or a sweep will start it. False for one never asked for, and for
     * one whose `execute` was cut off before it asked for the run: executing it again begins it.
     */
    readonly hasBegun: (
      executionId: string
    ) => Effect.Effect<boolean, CallFailed>;
  }
>()("iii-effect-workflow/History") {}

/** Any record, whatever it holds: one that no longer decodes is deleted and counted as well. */
const anyRecord: Table<Schema.Json> = { codec: Schema.Json };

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
        if (Option.isNone(yield* journal.get(anyRecord, slot))) {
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
          return "not_ended" as const;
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
          return "not_ended" as const;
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
        const records = yield* journal.list(anyRecord, slots.ofExecution(id));
        const left = records.length - (Option.isSome(execution) ? 1 : 0);
        if (left > 0) {
          yield* Effect.logWarning(
            `the history of workflow execution ${id} stays: ${left} of its steps have names that were not given`
          );
          return "steps_left" as const;
        }
        // The execution's own record last: until it is gone, asking again finds the rest.
        yield* journal.remove(slots.execution(id));
        return "gone" as const;
      }),
    hasBegun: (id) =>
      Effect.gen(function* readBegun() {
        if (inflight.runs.has(id)) {
          return true;
        }
        // The run row first: a run that parks saves its result before its row goes.
        if (Option.isSome(yield* journal.get(tables.runs, slots.run(id)))) {
          return true;
        }
        const stored = yield* journal.get(
          tables.executions,
          slots.execution(id)
        );
        return Option.exists(stored, ({ result }) => result !== undefined);
      }),
    isRunning: (id) =>
      inflight.runs.has(id)
        ? Effect.succeed(true)
        : journal.get(tables.runs, slots.run(id)).pipe(
            // A stuck one is started by nobody.
            Effect.map(Option.exists((row) => row.stuck !== true))
          ),
  };
};
