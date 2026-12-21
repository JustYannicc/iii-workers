import { Clock, Effect } from "effect";
import { bucketTime, quarter } from "ledger/contracts";

import { InvalidAttempt } from "./usage-turn.ts";

// Compare the locked PostgreSQL sample with the immediately following
// Gateway reading. One second leaves room for clock sync error and a slow
// round trip beyond 100 ms, but won't hide multi-second drift at midnight.
export const boundarySkewMs = 1000;

// Only PostgreSQL can move the reservation to the next quarter. If it
// crosses while we wait for the lock, take the next lock and check once.
export const admissionQuarter = <E, R>(
  time: Effect.Effect<number, E, R>,
  open: (bucket: number) => Effect.Effect<boolean, E, R>,
  lose: (bucket: number) => void
) =>
  Effect.gen(function* selectQuarter() {
    const first = bucketTime(yield* time);
    for (const bucket of [first, first + quarter]) {
      const available = yield* open(bucket);
      const sampled = yield* time;
      const database = bucketTime(sampled);
      if (database === bucket) {
        const local = yield* Clock.currentTimeMillis;
        if (
          bucketTime(local) === bucket ||
          Math.abs(local - sampled) <= boundarySkewMs
        ) {
          return available ? bucket : yield* Effect.fail(new InvalidAttempt());
        }
        break;
      }
      if (database !== bucket + quarter) {
        break;
      }
    }
    lose(first);
    return yield* Effect.fail(new InvalidAttempt());
  });
