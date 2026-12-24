import { planningEnrollment } from "access/queries";
import { Clock, Effect } from "effect";
import { currentLimits } from "health-contract/live-limits";
import type { LiveReport } from "health-contract/live-limits";
import { callerIs, EvlogLogger, implement } from "iii-effect";

import { week } from "./claude-inventory.ts";
import { readings } from "./collector.ts";
import { liveLimits, LiveLimitsFailure } from "./contracts.ts";
import type { EnrollmentTimeline } from "./history.ts";
import { limitReport } from "./live-limits-view.ts";
import { boundary, minute } from "./page-quarters.ts";
import { readPolicy } from "./policy.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";

// Do not switch back to live balances within a quarter where a small
// team could have used the pool. Apply simultaneous team changes together.
const verifiedSince = (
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
  let since: number | undefined;
  for (const time of [...changes.keys()].toSorted((a, b) => a - b)) {
    enrolled += changes.get(time) ?? 0;
    if (enrolled < 3) {
      since = undefined;
    } else {
      since ??= time;
    }
  }
  return since !== undefined && since <= from ? since : undefined;
};

// The caller holds one repeatable-read snapshot. Each quarter selects a
// single closing minute, independent of page opens, restarts and retries.
export const limitSnapshot = Effect.gen(function* readLimits() {
  const now = yield* Clock.currentTimeMillis;
  const close = boundary(now);
  const lookback = close - DEFAULT_MAX_SAMPLE_GAP_MS;
  // Reach past the oldest start a window without a reset time can have:
  // a week before an observation that lags its capture and this read.
  const roster = yield* planningEnrollment({
    from: close - week - 2 * DEFAULT_MAX_SAMPLE_GAP_MS,
    to: now + 1,
  });
  const since =
    roster.enrollment === undefined
      ? verifiedSince(roster, lookback, now)
      : undefined;
  const closing = (yield* readings(close - minute + 1, close)).filter(
    (r) => r.regular === true
  );
  const [only] = closing;
  if (closing.length !== 1 || !only) {
    return;
  }
  const latest =
    since === undefined
      ? undefined
      : (yield* readings(now - DEFAULT_MAX_SAMPLE_GAP_MS + 1, now)).findLast(
          (r) => r.regular === true
        );
  const policy = yield* readPolicy;
  return limitReport({
    closing: only,
    latest,
    now,
    close,
    since,
    reserve: policy.reserve,
  });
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
