import { Effect } from "effect";
import { bucketTime, quarter } from "ledger/contracts";
import type { Delivery } from "ledger/contracts";
import { retentionTime } from "ledger/ingest";

import { Contributions, directoryMarker } from "./contributions.ts";
import type { DirectoryEvidence } from "./contributions.ts";

const confirmationMs = 100;

class Interval {
  pending = 0;
  lost = false;
  readonly deliveries = new Set<string>();
  witnesses: Contributions | undefined = new Contributions();
  snapshot: ReturnType<Contributions["snapshot"]> | undefined;

  freeze(bucket: number, mark: ReturnType<typeof directoryMarker>) {
    if (this.witnesses) {
      this.snapshot = this.witnesses.snapshot(bucket, mark);
      this.witnesses = undefined;
    }
    return this.snapshot;
  }
}

// The cursor starts at the first whole quarter owned by this writer. Only
// there and later can the absence of admissions be evidence of idle time.
export const coverage = (first: number) => {
  const intervals = new Map<number, Interval>();
  const mark = directoryMarker();
  let next = first;
  let closedBefore = first;
  const interval = (bucket: number) => {
    const current = intervals.get(bucket) ?? new Interval();
    intervals.set(bucket, current);
    return current;
  };
  // Include observations inside Ledger, even when its transaction fails.
  // A clock correction must never let new witnesses into a frozen quarter.
  const observe = (millis: number): undefined => {
    const boundary = bucketTime(millis);
    if (boundary > closedBefore) {
      closedBefore = boundary;
      for (const [bucket, current] of intervals) {
        if (bucket < boundary) {
          current.freeze(bucket, mark);
        }
      }
    }
  };
  const time = retentionTime.pipe(
    Effect.tap((ms) =>
      Effect.sync(() => {
        observe(ms);
      })
    )
  );

  const reserve = (
    delivery: Delivery,
    caller: string,
    evidence?: DirectoryEvidence
  ) => {
    const { turn, deliveryId } = delivery;
    const { bucket } = turn;
    if (bucket < next) {
      return Effect.void;
    }
    const current = interval(bucket);
    // This marker survives rollback, a lost COMMIT reply or a late callback.
    current.pending += 1;
    const directory = evidence && {
      directoryRevision: evidence.directoryRevision,
      directoryHistory: evidence.directoryHistory,
    };
    return Effect.gen(function* confirm() {
      const start = performance.now();
      const now = yield* time.pipe(
        Effect.interruptible,
        Effect.timeout(confirmationMs)
      );
      const elapsed = Math.ceil(performance.now() - start);
      const id = deliveryId.toLowerCase();
      if (
        elapsed < confirmationMs &&
        bucketTime(now) === bucket &&
        now + elapsed < bucket + quarter &&
        bucket >= next &&
        bucket >= closedBefore &&
        current.witnesses &&
        !current.deliveries.has(id)
      ) {
        current.witnesses.add(turn, caller, directory);
        current.deliveries.add(id);
        current.pending -= 1;
      }
    }).pipe(Effect.ignoreCause);
  };

  return {
    observe,
    time,
    reserve,
    get next() {
      return next;
    },
    lose(bucket: number) {
      if (bucket >= next) {
        interval(bucket).lost = true;
      }
    },
    candidate() {
      const current = interval(next);
      if (current.lost || current.pending !== 0 || next >= closedBefore) {
        return;
      }
      const snapshot = current.freeze(next, mark);
      if (!snapshot) {
        return;
      }
      return {
        certificate: snapshot.certificate,
        deliveries: [...current.deliveries],
      };
    },
    advance() {
      intervals.delete(next);
      next += quarter;
    },
  };
};
