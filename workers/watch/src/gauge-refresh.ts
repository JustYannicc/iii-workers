import { planningEnrollment } from "access/queries";
import { Clock, Effect } from "effect";
import type { SqlClient } from "effect/sql";
import { GaugeFailure } from "health-contract/gauge-source";
import type { Gauges } from "health-contract/gauges";
import { check } from "iii-effect-adapters/generation";
import type { Generation } from "iii-effect-adapters/generation";
import { privateSql } from "iii-effect-adapters/private-sql";

import { isInvalidCapture } from "./failure.ts";
import type { WatchUnavailable } from "./failure.ts";
import { reuseGauges } from "./gauge-reuse.ts";
import type { GaugePlan } from "./gauge-reuse.ts";
import { comparisonTimes, liveReach } from "./gauge-speed.ts";
import { boundary, minute } from "./page-quarters.ts";
import { checkSizes, horizon, PlanTimeout } from "./planning-inputs.ts";
import { readPolicy } from "./policy.ts";
import { snapshot } from "./queries.ts";
import type { readSlot } from "./read-slot.ts";
import type { Reading } from "./readings.ts";
import { planningReadings, PlanTooLarge } from "./stored-reading.ts";

const unavailable = () => new GaugeFailure({ reason: "unavailable" });

const refresh = (plan: GaugePlan) =>
  snapshot(
    Effect.gen(function* refreshReadings() {
      const { stamp } = plan;
      const now = yield* Clock.currentTimeMillis;
      if (!stamp || now < stamp.at || now >= stamp.until) {
        return;
      }
      const from = boundary(stamp.at) - horizon;
      // No Ledger cells are loaded on a refresh.
      yield* checkSizes(from, from, now);
      const policy = yield* readPolicy;
      const roster = yield* planningEnrollment({ from, to: now + 1 });
      if (roster.enrollment !== undefined) {
        return { enrollment: roster.enrollment, providers: [] };
      }
      // The readings before the replay's own can stand in for an account that
      // it lacks, up to two minutes in a row. Up to 19 recent minutes and five
      // 33-minute comparisons, plus room for extra observations. Count them
      // before filtering.
      const budget = { rows: 240, bytes: 8 * 1024 * 1024 };
      const recent = yield* planningReadings(
        Math.min(stamp.capture - 3 * minute - 1, now - liveReach),
        now,
        budget
      );
      const live = recent.filter((r) => r.regular === true);
      const latest = live.at(-1);
      if (!latest || !live.some((row) => row.at === stamp.capture)) {
        return;
      }
      // A failed comparison cannot supply a partial baseline. Keep the
      // verified current reading, but let SQL and generation failures escape.
      const comparisons = yield* Effect.gen(function* compare() {
        const history: Reading[] = [];
        for (const end of comparisonTimes(latest.at, policy.zone)) {
          const past = yield* planningReadings(
            end - 31 * minute,
            end + minute,
            budget
          );
          history.push(...past.filter((r) => r.regular === true));
        }
        return history;
      }).pipe(
        Effect.catchIf(
          (failure) =>
            failure instanceof PlanTooLarge || isInvalidCapture(failure),
          () => Effect.succeed(null)
        )
      );
      return reuseGauges(plan, { now, policy, roster }, live, comparisons);
    })
  ).pipe(privateSql, Effect.mapError(unavailable));

// Share only in-flight work. Every subsequent read must prove eligibility
// again before publishing any cached number.
export const sharedGauges = <R>(
  replay: Effect.Effect<GaugePlan, WatchUnavailable | PlanTimeout>,
  slot: ReturnType<typeof readSlot>,
  update: (
    plan: GaugePlan
  ) => Effect.Effect<Gauges | undefined, GaugeFailure, R>,
  generation: Effect.Effect<void, GaugeFailure, R>
) => {
  let saved: GaugePlan | undefined;
  const once = Effect.gen(function* readOnce() {
    yield* generation;
    const plan = saved;
    saved = undefined;
    if (plan?.stamp) {
      const current = yield* update(plan);
      if (current) {
        yield* generation;
        if (current.projectedAt !== undefined) {
          if ((yield* Clock.currentTimeMillis) >= plan.stamp.until) {
            return yield* unavailable();
          }
          saved = plan;
        }
        return current;
      }
    }
    const next = yield* slot.page(
      replay.pipe(
        Effect.mapError((failure) =>
          failure instanceof PlanTimeout
            ? new GaugeFailure({ reason: "timeout" })
            : unavailable()
        )
      ),
      new GaugeFailure({ reason: "busy" })
    );
    yield* generation;
    if (next.stamp) {
      if ((yield* Clock.currentTimeMillis) >= next.stamp.until) {
        return yield* unavailable();
      }
      saved = next;
    }
    return next.view;
  });
  return Effect.cachedWithTTL(once, "0 millis");
};

export const liveGauges = (
  replay: Effect.Effect<GaugePlan, WatchUnavailable | PlanTimeout>,
  slot: ReturnType<typeof readSlot>,
  token: Generation
): Effect.Effect<Effect.Effect<Gauges, GaugeFailure, SqlClient.SqlClient>> =>
  sharedGauges(
    replay,
    slot,
    refresh,
    check(token).pipe(privateSql, Effect.mapError(unavailable))
  );
