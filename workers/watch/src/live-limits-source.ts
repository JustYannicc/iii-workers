import { planningEnrollment } from "access/queries";
import { Clock, Effect } from "effect";
import { currentLimits } from "health-contract/live-limits";
import type { LiveReport } from "health-contract/live-limits";
import { callerIs, EvlogLogger, implement } from "iii-effect";

import { readings } from "./collector.ts";
import { liveLimits, LiveLimitsFailure } from "./contracts.ts";
import type { EnrollmentTimeline } from "./history.ts";
import { limitReport } from "./live-limits-view.ts";
import { boundary, minute } from "./page-quarters.ts";
import { readPolicy } from "./policy.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";

// Do not switch back to live balances within a quarter where a small
// team could have used the pool. Apply simultaneous team changes together.
const liveThroughout = (
  roster: EnrollmentTimeline,
  from: number,
  now: number
) => {
  const changes = new Map<number, number>();
  for (const row of roster.intervals) {
    changes.set(row.from, (changes.get(row.from) ?? 0) + row.enrolled);
    if (row.to !== null && row.to <= now) {
      changes.set(row.to, (changes.get(row.to) ?? 0) - row.enrolled);
    }
  }
  let enrolled = 0;
  for (const time of [...changes.keys()].toSorted((a, b) => a - b)) {
    enrolled += changes.get(time) ?? 0;
    if (enrolled < 3) {
      return false;
    }
  }
  return changes.has(from) && enrolled >= 3;
};

// The caller holds one repeatable-read snapshot. Each quarter selects a
// single closing minute, independent of page opens, restarts and retries.
export const limitSnapshot = Effect.gen(function* readLimits() {
  const now = yield* Clock.currentTimeMillis;
  const close = boundary(now);
  const from = close - DEFAULT_MAX_SAMPLE_GAP_MS + 1;
  const roster = yield* planningEnrollment({ from, to: now + 1 });
  if (
    roster.enrollment === "unverified" ||
    roster.enrollment === "unobserved"
  ) {
    return;
  }
  const live =
    roster.enrollment === undefined && liveThroughout(roster, from, now);
  const asOf = live ? now : close;
  const duration = live ? DEFAULT_MAX_SAMPLE_GAP_MS : minute;
  const recent = yield* readings(asOf - duration + 1, asOf);
  const scheduled = recent.filter((row) => row.regular === true);
  if (!live && scheduled.length !== 1) {
    return;
  }
  const policy = yield* readPolicy;
  return limitReport(
    scheduled.at(-1),
    asOf,
    live ? "live" : "quarter",
    policy.reserve
  );
});

const unavailable = () => new LiveLimitsFailure({ reason: "unavailable" });

export const limitsLive = <R = never>(
  read?: Effect.Effect<LiveReport | undefined, unknown, R>
) =>
  implement(liveLimits, () =>
    Effect.gen(function* readBalances() {
      if (!(yield* callerIs((worker) => worker === "gateway"))) {
        return yield* new LiveLimitsFailure({ reason: "refused" });
      }
      if (!read) {
        return yield* unavailable();
      }
      const report = yield* read.pipe(
        Effect.timeout("5 seconds"),
        Effect.mapError(unavailable)
      );
      const current =
        report && currentLimits(report, yield* Clock.currentTimeMillis);
      if (!current) {
        return yield* unavailable();
      }
      (yield* EvlogLogger).set({ liveLimits: "ok" });
      return current;
    }).pipe(Effect.catchDefect(() => Effect.fail(unavailable())))
  );
