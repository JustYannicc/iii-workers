// A search run to its end without holding the worker: a few milliseconds at a time, inside the
// time the settings give it.
import { Effect } from "effect";

import type { StoreUnavailable } from "./contracts.ts";
import { hintsFor } from "./hints.ts";
import type { Condition } from "./match.ts";
import type { Found, Query, Search } from "./search.ts";
import { settings } from "./settings.ts";
import { reading, Store } from "./store.ts";

// How long a search runs before it lets other work in. `Effect.yieldNow` hands the thread back
// to the event loop (the scheduler's next tick is a `setImmediate`).
const SLICE_MS = 8;

/**
 * Run a search to its end in slices of a few milliseconds, with the event loop let in between:
 * the worker keeps answering other calls, and interrupting the caller stops the search.
 */
export const drive = <A>(
  start: () => Generator<undefined, A>
): Effect.Effect<A, StoreUnavailable> =>
  Effect.suspend(() => {
    const run = start();
    const closing: Generator<undefined, unknown> = run;
    const slice: Effect.Effect<A, StoreUnavailable> = reading(() => {
      const until = performance.now() + SLICE_MS;
      while (true) {
        const step = run.next();
        if (step.done === true) {
          return { done: true as const, value: step.value };
        }
        if (performance.now() >= until) {
          return { done: false as const };
        }
      }
    }).pipe(
      Effect.flatMap((step) =>
        step.done
          ? Effect.succeed(step.value)
          : Effect.andThen(Effect.yieldNow, slice)
      )
    );
    return slice.pipe(
      // Ends the rows the search still had open, however it stopped.
      Effect.ensuring(
        Effect.sync(() => {
          closing.return(undefined);
        })
      )
    );
  });

/**
 * Run a walk of the store within the search time the settings allow: `start` gets the open
 * store's search and the question it must ask at every pause.
 */
export const within = <A>(
  start: (search: Search, expired: () => boolean) => Generator<undefined, A>
) =>
  Effect.gen(function* withinBudget() {
    const { searchSeconds } = yield* settings.get;
    const { search } = yield* (yield* Store).open;
    const deadline = performance.now() + searchSeconds * 1000;
    return yield* drive(() =>
      start(search, () => performance.now() >= deadline)
    );
  });

/** Find events within the search time the settings allow. */
export const find = (query: Query) =>
  within((search, expired): Generator<undefined, Found> =>
    search.run(query, expired)
  );

/** Why a search that found nothing may have found nothing (hints.ts). */
export const hinting = (
  conditions: readonly Condition[],
  window: {
    readonly from?: number | undefined;
    readonly to?: number | undefined;
  }
) =>
  Effect.gen(function* hintsOfStore() {
    const { db } = yield* (yield* Store).open;
    return yield* reading(() => hintsFor(db, conditions, window));
  });

/** Milliseconds since `started` (a `performance.now()`), to a tenth. */
export const elapsedMs = (started: number): number =>
  Math.round((performance.now() - started) * 10) / 10;
