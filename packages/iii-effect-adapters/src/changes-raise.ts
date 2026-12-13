// The raises of one look: each due change claimed by compare-and-set immediately before its raise,
// one claim per raise, so a look stopped part way leaves at most the one raise in flight counted,
// and two copies looking at once cannot both claim from the same record. A raise that fails leaves
// that change due and the look goes on to the next one: order across changes is not promised.
import { Effect } from "effect";
import { EvlogLogger, neverLanded, raise } from "iii-effect";
import type { IIIWorker } from "iii-effect";
import type { FunctionSpec } from "iii-effect/contract";

import { withDone, withGivenUp, withTries } from "./changes-record.ts";
import type { Due } from "./changes-record.ts";
import type { Change } from "./changes-shapes.ts";
import type { Written } from "./changes-store.ts";

/**
 * How many changes are pending in `due`: taken onto it (tried, or refused and given back) and
 * neither raised nor given up on yet. `dueLimit` bounds this; what was raised while the cursor is
 * held is bounded by what one poll answers.
 */
export const pendingIn = (due: Due) => {
  const settled = new Set([...(due.done ?? []), ...(due.gave_up ?? [])]);
  return Object.keys(due.attempts ?? {}).filter((id) => !settled.has(id))
    .length;
};

/** What a look's raises came to. */
export interface Raised {
  // The due list as it should be kept.
  readonly due: Due;
  readonly failed: readonly { readonly id: string; readonly landed: boolean }[];
  readonly gaveUp: readonly string[];
  // Raises were left for the next look (`raisesPerLook`).
  readonly more: boolean;
  // `dueLimit` changes were pending, so no new change was taken onto the due list.
  readonly full: boolean;
  // A claim was not written, and the look stopped: another copy wrote the due list first (`lost`),
  // or state did not answer (`failed`).
  readonly overtaken: "lost" | "failed" | undefined;
  readonly raised: readonly string[];
}

/** One raise through the engine: undefined when it was taken, else its failure, logged. */
const raiseOne = <C extends Change>(
  route: (change: C) => FunctionSpec<C, C, never>,
  change: C
) =>
  raise(route(change), change).pipe(
    Effect.as(undefined),
    Effect.catchTag("CallFailed", (failure) =>
      Effect.gen(function* failed() {
        (yield* EvlogLogger).set({
          changes: {
            failed: {
              code: failure.code,
              event_id: change.event_id,
              reason: failure.message,
            },
          },
        });
        return failure;
      })
    )
  );

/**
 * Raises what is due, in order, each claimed immediately before its raise. A failed raise leaves
 * that change due and the look goes on; a refused one gives its try back, written over this
 * look's own claim (its token) or not at all.
 */
export const raiseDue = <C extends Change>(
  changes: readonly C[],
  look: {
    readonly route: (change: C) => FunctionSpec<C, C, never>;
    readonly attempts: number;
    readonly most: number;
    readonly limit: number;
    readonly due: Due;
    readonly token: string;
    readonly save: (next: Due) => Effect.Effect<Written, never, IIIWorker>;
  }
) =>
  Effect.gen(function* raiseEach() {
    let { due } = look;
    const raised: string[] = [];
    const gaveUp: string[] = [];
    const failed: { readonly id: string; readonly landed: boolean }[] = [];
    let claims = 0;
    const stop = (
      more: boolean,
      overtaken: "lost" | "failed" | undefined,
      full: boolean
    ): Raised => ({
      due,
      failed,
      full,
      gaveUp,
      more,
      overtaken,
      raised,
    });
    for (const change of changes) {
      const id = change.event_id;
      if (
        due.done?.includes(id) === true ||
        due.gave_up?.includes(id) === true
      ) {
        continue;
      }
      const n = due.attempts?.[id] ?? 0;
      // A full due list takes no new change: it waits at the service, behind the held cursor.
      if (due.attempts?.[id] === undefined && pendingIn(due) >= look.limit) {
        return stop(false, undefined, true);
      }
      if (n >= look.attempts) {
        gaveUp.push(id);
        due = withGivenUp(due, id);
        continue;
      }
      if (claims >= look.most) {
        return stop(true, undefined, false);
      }
      due = withTries(due, id, n + 1, look.token);
      const claimed = yield* look.save(due);
      if (claimed !== "written") {
        return stop(false, claimed, false);
      }
      claims += 1;
      const failure = yield* raiseOne(look.route, change);
      if (failure === undefined) {
        raised.push(id);
        due = withDone(due, id);
      } else {
        const landed = !neverLanded(failure);
        failed.push({ id, landed });
        if (!landed) {
          due = withTries(due, id, n, look.token);
        }
      }
    }
    return stop(false, undefined, false);
  });
