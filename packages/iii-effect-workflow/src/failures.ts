// Runs the journal cut short: counted on the run row, and at a limit the row is marked stuck so
// sweeps stop replaying an execution whose journal writes keep failing.
import { Effect, Option } from "effect";
import { failureName } from "iii-effect";
import type { CallFailed } from "iii-effect/contract";

import type { Journal } from "./journal.ts";
import { tables } from "./records.ts";
import type { RunRow, Slots } from "./records.ts";

/** Whether a run row carries a count of failed runs. */
export const counted = (row: RunRow) =>
  row.failures !== undefined || row.stuck !== undefined;

/** Counting failed runs on the run rows of one journal. */
export const makeFailures = (options: {
  readonly journal: Journal;
  readonly slots: Slots;
  readonly stuckAfter: number;
  readonly detached: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>;
}) => {
  const { detached, journal, slots } = options;

  /**
   * A run ended without a result because the journal failed: count it on the run row, and at
   * `stuckAfter` mark the row stuck so sweeps leave it alone. Logged once, when it gets stuck.
   * A journal too far gone to take the count is an outage, not a stuck run: nothing is counted.
   */
  const recordFailure = (id: string, failed: CallFailed) =>
    Effect.gen(function* countFailure() {
      const slot = slots.run(id);
      const row = yield* journal.get(tables.runs, slot);
      if (Option.isNone(row)) {
        return;
      }
      const failures = (row.value.failures ?? 0) + 1;
      const stuck = failures >= options.stuckAfter;
      const next = {
        ...row.value,
        error: failed.code,
        failures,
        ...(stuck ? { stuck: true } : {}),
      };
      const swapped = yield* journal.swap(tables.runs, slot, row.value, next);
      if (swapped && stuck && row.value.stuck !== true) {
        yield* detached(
          Effect.logError(
            `workflow run stuck after ${failures} runs the journal cut short; sweeps skip it until Workflow.resume`,
            { error: failed.code, executionId: id }
          )
        );
      }
    }).pipe(
      Effect.catchTag("CallFailed", (outage) =>
        detached(
          Effect.logWarning(
            `workflow run failure not counted: ${failureName(outage)}`
          )
        )
      )
    );

  /** A run that recorded its result starts the count again. */
  const clearFailures = (id: string) =>
    Effect.gen(function* resetCount() {
      const slot = slots.run(id);
      const row = yield* journal.get(tables.runs, slot);
      if (Option.isSome(row) && counted(row.value)) {
        const { error, failures, stuck, ...clean } = row.value;
        yield* journal.swap(tables.runs, slot, row.value, clean);
      }
    });

  return { clearFailures, recordFailure };
};
