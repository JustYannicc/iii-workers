// Recording what a run settled on in its execution's `exec` record. A result that cannot be
// recorded is a failed run: its row stays, a sweep replays it, and the stuck rule bounds that.
import { Effect, Exit, Option } from "effect";
import { Workflow } from "effect/workflow";
import { CallFailed } from "iii-effect/contract";

import type { Journal } from "./journal.ts";
import { encodeResult, isComplete, tables } from "./records.ts";
import type { Execution, Slots } from "./records.ts";

/** The code of a run whose result kept losing its compare-and-set. */
export const ResultNotSaved = "result_not_saved";

/** Saving a run's result into its `exec` record, over one journal. */
export const makeResults = (
  journal: Journal,
  slots: Slots,
  detached: <A, E>(effect: Effect.Effect<A, E>) => Effect.Effect<A, E>
) => {
  /**
   * Write a run's result into its `exec` record, unless one is complete there already. `read` is
   * the record the run started from, tried first. False when there is no `exec` record.
   */
  const save = (
    id: string,
    workflow: Workflow.Any,
    result: Workflow.Result<unknown, unknown>,
    read: Execution
  ) =>
    Effect.gen(function* recordResult() {
      const encoded = yield* encodeResult(workflow, result);
      const slot = slots.execution(id);
      // One owner writes results; a lost swap means a stale read, so read again. The first try
      // compares against what the run read: if that is stale, the swap loses and the next reads.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const stored =
          attempt === 0
            ? Option.some(read)
            : yield* journal.get(tables.executions, slot);
        if (Option.isNone(stored)) {
          return false;
        }
        if (isComplete(stored.value.result)) {
          return true;
        }
        const next = { ...stored.value, result: encoded };
        if (yield* journal.swap(tables.executions, slot, stored.value, next)) {
          return true;
        }
      }
      const failed = new CallFailed({
        code: ResultNotSaved,
        functionId: "state::compare-and-set",
        message: `the result of ${id} lost its compare-and-set 3 times: the stored exec record is not what this engine reads back`,
      });
      yield* detached(Effect.logError("workflow result not recorded", failed));
      return yield* failed;
    });

  /**
   * Save a completion; one its schema refuses ends the execution with that defect instead. The
   * completion saved, and whether there is an `exec` record.
   */
  const saveCompletion = (
    id: string,
    workflow: Workflow.Any,
    result: Workflow.Complete<unknown, unknown>,
    read: Execution
  ) => {
    const saving = (completion: Workflow.Complete<unknown, unknown>) =>
      save(id, workflow, completion, read).pipe(
        Effect.map((found) => [completion, found] as const)
      );
    return saving(result).pipe(
      Effect.catchDefect((defect) =>
        saving(new Workflow.Complete({ exit: Exit.die(defect) }))
      )
    );
  };

  /** Say that a run's result was not recorded, unless that was logged where it was given up. */
  const notSaved = (failed: CallFailed) =>
    detached(
      failed.code === ResultNotSaved
        ? Effect.void
        : Effect.logWarning(
            "workflow result not recorded; a sweep replays the run",
            failed
          )
    );

  return { notSaved, save, saveCompletion };
};
