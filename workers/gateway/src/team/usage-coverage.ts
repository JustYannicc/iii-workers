import { Effect } from "effect";
import { bucketTime, quarter } from "ledger/contracts";
import type { Delivery } from "ledger/contracts";
import { retentionTime, usageDay } from "ledger/ingest";

import {
  Contributions,
  dayContributions,
  directoryMarker,
} from "./contributions.ts";
import type { DirectoryEvidence } from "./contributions.ts";

const confirmationMs = 100;

class Interval {
  certifiedDayStart: number | undefined;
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
  let completeFrom = first;
  let day: ReturnType<typeof dayContributions> | undefined;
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
      if (day && boundary >= day.to) {
        if (day.enough) {
          interval(day.to - quarter).certifiedDayStart = day.from;
        }
        day = undefined;
      }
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

  // Both callbacks run after commit. A missed admission leaves a gap.
  // A missed settlement simply supplies no witness.
  const confirmInTime = (
    bucket: number,
    confirmed: (witnesses: Contributions) => void
  ) =>
    Effect.gen(function* confirm() {
      const start = performance.now();
      const now = yield* time.pipe(
        Effect.interruptible,
        Effect.timeout(confirmationMs)
      );
      const elapsed = Math.ceil(performance.now() - start);
      const witnesses = intervals.get(bucket)?.witnesses;
      if (
        elapsed < confirmationMs &&
        bucketTime(now) === bucket &&
        now + elapsed < bucket + quarter &&
        bucket >= next &&
        bucket >= closedBefore &&
        witnesses
      ) {
        confirmed(witnesses);
      }
    }).pipe(Effect.ignoreCause);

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
    return confirmInTime(bucket, (witnesses) => {
      const id = deliveryId.toLowerCase();
      if (current.deliveries.has(id)) {
        return;
      }
      const checked = witnesses.admit(delivery, caller, directory);
      if (!day) {
        const range = usageDay(bucket);
        if (range && range.from >= completeFrom) {
          day = dayContributions(range);
        }
      }
      day?.observe(checked ? directory : undefined);
      current.deliveries.add(id);
      current.pending -= 1;
    });
  };

  return {
    observe,
    time,
    reserve,
    settle(delivery: Delivery, caller: string) {
      return confirmInTime(delivery.turn.bucket, (witnesses) => {
        if (witnesses.complete(delivery, caller)) {
          day?.add(caller);
        }
      });
    },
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
      const range = usageDay(next);
      const certificate =
        range?.to === next + quarter
          ? {
              ...snapshot.certificate,
              poolDaySafe:
                completeFrom <= range.from &&
                current.certifiedDayStart === range.from,
            }
          : snapshot.certificate;
      return {
        certificate,
        deliveries: [...current.deliveries],
      };
    },
    advance(sealed = false) {
      intervals.delete(next);
      next += quarter;
      // A restart, lost confirmation or unmatched delivery leaves a gap.
      // Never certify a day containing one, even with three other witnesses.
      if (!sealed) {
        completeFrom = next;
        if (day && day.from < completeFrom) {
          day = undefined;
        }
      }
    },
  };
};
