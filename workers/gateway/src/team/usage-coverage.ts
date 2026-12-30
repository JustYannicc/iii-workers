import { Effect } from "effect";
import { bucketTime, quarter } from "ledger/contracts";
import type { Delivery, Turn } from "ledger/contracts";
import { retentionTime, usageDay } from "ledger/ingest";

import { Contributions, dayContributions } from "./contributions.ts";
import type { DirectoryEvidence } from "./contributions.ts";

const confirmationMs = 100;

class Interval {
  certifiedDayStart: number | undefined;
  pending = 0;
  // Refused requests of this quarter that still wait to be written.
  expected = 0;
  recheckAt: number | undefined;
  lost = false;
  readonly deliveries = new Set<string>();
  witnesses: Contributions | undefined;
  snapshot: ReturnType<Contributions["certificate"]> | undefined;

  constructor(bucket: number) {
    this.witnesses = new Contributions(bucket);
  }

  freeze(bucket: number) {
    if (this.witnesses) {
      this.snapshot = this.witnesses.certificate(bucket);
      this.witnesses = undefined;
    }
    return this.snapshot;
  }
}

// The cursor starts at the first whole quarter owned by this writer. Only
// there and later can the absence of admissions be evidence of idle time.
export const coverage = (first: number) => {
  const intervals = new Map<number, Interval>();
  let next = first;
  const expects = (bucket: number) =>
    (intervals.get(bucket)?.expected ?? 0) > 0;
  let closedBefore = first;
  let completeFrom = first;
  let day: ReturnType<typeof dayContributions> | undefined;
  const interval = (bucket: number) => {
    const current = intervals.get(bucket) ?? new Interval(bucket);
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
          current.freeze(bucket);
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

  // Admission and settlement each need a fresh sample inside the quarter.
  const whileOpen = (
    bucket: number,
    apply: (witnesses: Contributions) => void
  ) =>
    Effect.gen(function* confirmCommit() {
      const start = performance.now();
      const now = yield* time.pipe(
        Effect.interruptible,
        Effect.timeout(confirmationMs)
      );
      const elapsed = Math.ceil(performance.now() - start);
      const witnesses = intervals.get(bucket)?.witnesses;
      if (
        witnesses &&
        elapsed < confirmationMs &&
        now >= bucket &&
        now + elapsed < bucket + quarter &&
        bucket >= closedBefore
      ) {
        apply(witnesses);
      }
    }).pipe(Effect.ignoreCause);

  const reserve = (
    delivery: Delivery,
    caller: string,
    evidence?: DirectoryEvidence,
    onRetry?: (release: () => void) => void
  ) => {
    const { turn, deliveryId } = delivery;
    const { bucket } = turn;
    if (bucket < next) {
      return Effect.void;
    }
    const current = interval(bucket);
    const id = deliveryId.toLowerCase();
    let cancelled = false;
    current.pending += 1;
    // A retry cancels only its own rolled-back reservation. An already
    // confirmed identity cannot account for a second admission.
    onRetry?.(() => {
      if (!cancelled && !current.deliveries.has(id)) {
        cancelled = true;
        current.pending -= 1;
      }
    });
    const directory = evidence && {
      directoryRevision: evidence.directoryRevision,
      directoryHistory: evidence.directoryHistory,
    };
    // Entry into this writer's afterCommit proves the row committed in
    // this generation, but says nothing about witness eligibility.
    return Effect.suspend(() => {
      if (
        cancelled ||
        intervals.get(bucket) !== current ||
        current.deliveries.has(id)
      ) {
        return Effect.void;
      }
      if (bucket < closedBefore) {
        // A newly populated cell cannot inherit an idle segment seal.
        const frozen = current.freeze(bucket);
        if (
          frozen &&
          frozen.cells?.some(
            (cell) =>
              cell.team === turn.team &&
              cell.provider === turn.provider &&
              cell.model === turn.model
          ) !== true
        ) {
          current.snapshot = { ...frozen, segments: false };
        }
      } else {
        current.witnesses?.populate(turn);
      }
      current.deliveries.add(id);
      current.pending -= 1;
      // Without evidence there is no witness to confirm, so no clock to ask.
      if (!directory) {
        return Effect.void;
      }
      return whileOpen(bucket, (witnesses) => {
        if (witnesses.admit(delivery, caller, directory) && !day) {
          const range = usageDay(bucket);
          if (range && range.from >= completeFrom) {
            day = dayContributions(range);
          }
        }
      });
    });
  };

  return {
    observe,
    time,
    reserve,
    settle(delivery: Delivery, caller: string) {
      const { bucket } = delivery.turn;
      return whileOpen(bucket, (witnesses) => {
        witnesses.complete(delivery, caller, day);
      });
    },
    get next() {
      return next;
    },
    /** A quarter is not closed while refused requests of it wait to be written. */
    expects,
    openFrom: (bucket: number) =>
      bucket >= first && bucket < next ? next : bucket,
    expect(turn: Pick<Turn, "bucket" | "model" | "provider" | "team">) {
      const { bucket } = turn;
      if (bucket >= next) {
        const current = interval(bucket);
        current.expected += 1;
        if (bucket >= closedBefore) {
          current.witnesses?.populate(turn);
        }
      }
    },
    arrived(bucket: number) {
      const current = intervals.get(bucket);
      if (current && current.expected > 0) {
        current.expected -= 1;
      }
    },
    lose(bucket: number) {
      if (bucket >= next) {
        interval(bucket).lost = true;
      }
    },
    // A denial can commit ready and flush on another connection before
    // its admission callback runs. Give that callback one bounded chance.
    confirming(now: number) {
      const current = intervals.get(next);
      if (!current || current.pending === 0) {
        return false;
      }
      current.recheckAt ??= now + confirmationMs;
      return now < current.recheckAt;
    },
    candidate() {
      const current = interval(next);
      if (current.lost || current.pending !== 0 || next >= closedBefore) {
        return;
      }
      const snapshot = current.freeze(next);
      if (!snapshot) {
        return;
      }
      const range = usageDay(next);
      const certificate =
        range?.to === next + quarter
          ? {
              ...snapshot,
              poolDaySafe:
                completeFrom <= range.from &&
                current.certifiedDayStart === range.from,
            }
          : snapshot;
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
