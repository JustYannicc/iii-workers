// Which watches a pass takes: things whose turn it is, and watches with something to settle.
import { Clock, Duration, Effect } from "effect";
import type { IIIWorker } from "iii-effect";

import type { attendance } from "./watch-heard.ts";
import type { LookFailure } from "./watch-options.ts";
import { restAfter } from "./watch-rest.ts";

const MAX_WAIT_MS = Duration.toMillis(Duration.minutes(30));

/** How long a thing is left alone after `failures` looks in a row that failed. */
export const waitAfter = (
  failure: LookFailure,
  failures: number,
  every: number
) =>
  Math.max(
    restAfter(failure),
    Math.min(every * 2 ** Math.min(failures, 10), MAX_WAIT_MS)
  );

interface Watched {
  readonly looked_at: number;
  readonly owed?: unknown;
  readonly watch_id: string;
}

/** When the thing of these watches was last read, for any of them. */
const lastRead = (group: readonly Watched[]) =>
  Math.max(...group.map(({ looked_at }) => looked_at));

/**
 * Sorts watches into things to read, each with every watch there for it, and what else is due. What
 * was read longest ago comes first: a service that allows fewer looks than there are things then
 * keeps none of them waiting for good.
 */
export const sorting =
  <R extends Watched>(options: {
    /** Whether the watch has something to settle without a look, such as its end. */
    readonly isStepDue: (record: R, now: number, isHeard: boolean) => boolean;
    /** How long the service still wants to be left alone about its thing. */
    readonly restMs: (record: R, now: number) => number;
    readonly there: ReturnType<typeof attendance>;
    readonly thingKey: (record: R) => string;
    readonly unobservedMs: number;
  }) =>
  (
    records: readonly R[],
    every: number
  ): Effect.Effect<
    { readonly due: readonly (readonly [R, ...R[]])[]; readonly others: R[] },
    never,
    IIIWorker
  > =>
    Effect.gen(function* sortWatches() {
      const { isStepDue, restMs, there, thingKey, unobservedMs } = options;
      const now = yield* Clock.currentTimeMillis;
      const listening: R[] = [];
      const others: R[] = [];
      for (const record of records) {
        const id = record.watch_id;
        const isHeard = yield* there.noteObserved(id, now);
        const isAbandoned = there.awayMs(id) >= unobservedMs;
        if (record.owed !== undefined) {
          if (isHeard || isAbandoned) {
            others.push(record);
          }
        } else if (isHeard) {
          listening.push(record);
        } else if (isStepDue(record, now, false)) {
          others.push(record);
        }
      }
      const due: (readonly [R, ...R[]])[] = [];
      for (const [thing, group] of Map.groupBy(listening, thingKey)) {
        const [first, ...more] = group;
        const isBack = group.some(({ watch_id }) => there.isBack(watch_id));
        if (
          first !== undefined &&
          restMs(first, now) === 0 &&
          there.isDue(thing, { every, isBack, now })
        ) {
          due.push([first, ...more]);
        } else {
          others.push(...group.filter((one) => isStepDue(one, now, true)));
        }
      }
      due.sort((one, other) => lastRead(one) - lastRead(other));
      return { due, others };
    });
