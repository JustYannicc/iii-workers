import { Clock, Effect } from "effect";
import { bucketTime, quarter } from "ledger/contracts";

import { InvalidAttempt } from "./usage-turn.ts";

// Recheck both clocks under the quarter lock before reserving anything.
// A single forward crossing can happen while the admission waits for the
// lock, or between the two clock samples. Never chase a moving clock.
export const admissionQuarter = <E, R>(
  time: Effect.Effect<number, E, R>,
  open: (bucket: number) => Effect.Effect<boolean, E, R>,
  lose: (bucket: number) => void
) =>
  Effect.gen(function* selectQuarter() {
    const first = bucketTime(yield* time);
    for (const bucket of [first, first + quarter]) {
      const available = yield* open(bucket);
      const database = bucketTime(yield* time);
      const local = bucketTime(yield* Clock.currentTimeMillis);
      if (database === bucket && local === bucket) {
        return available ? bucket : yield* Effect.fail(new InvalidAttempt());
      }
      const crossing = bucket + quarter;
      if (
        Math.max(database, local) !== crossing ||
        Math.min(database, local) < bucket
      ) {
        break;
      }
    }
    lose(first);
    return yield* Effect.fail(new InvalidAttempt());
  });
