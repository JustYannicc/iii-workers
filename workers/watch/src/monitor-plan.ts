import { Clock, Effect, Result, Schema } from "effect";
import type { Duration } from "effect";
import { SqlError } from "effect/sql";
import { largeRequests } from "health-contract/forecast-view";

import type { WatchUnavailable } from "./failure.ts";
import { PlanTimeout } from "./planning-inputs.ts";
import type { PlanTiming } from "./planning-pressure.ts";
import { exceedsBudget } from "./projection.ts";
import type { PlanningCutoff } from "./queries.ts";
import { plan } from "./queries.ts";
import { DEFAULT_MAX_SAMPLE_GAP_MS } from "./readings.ts";
import { Projection } from "./report.ts";
import type { PlanTooLarge } from "./stored-reading.ts";

/** Providers whose dial is below the reserve, and those where it is not yet clearly
 * above it. */
const DialReserve = Schema.Struct({
  belowReserve: Schema.optionalKey(Schema.Array(Schema.String)),
  nearReserve: Schema.optionalKey(Schema.Array(Schema.String)),
});

// Private reply only. The serialized stage loses the exact annual cost,
// so the thread must make the comparison before posting it.
export const MonitorReply = Schema.Struct({
  projection: Projection,
  breaches: Schema.Array(Schema.String),
  overBudget: Schema.Boolean,
  ...DialReserve.fields,
});

export type MonitorRead = (
  limit: number | null,
  cutoff: PlanningCutoff,
  observe?: (sample: PlanTiming) => void
) => Effect.Effect<
  {
    readonly projection: Projection;
    readonly breaches: ReadonlySet<string>;
    readonly overBudget: boolean;
  } & typeof DialReserve.Type,
  WatchUnavailable | PlanTooLarge | PlanTimeout
>;

// Run inside the monitor permit. The page holding it before us is
// charged to neither our deadline nor our measured duration.
export const admittedPlan = (
  read: ReturnType<MonitorRead>,
  cutoff: PlanningCutoff,
  deadline: Duration.Input,
  observe?: (sample: PlanTiming) => void
) =>
  Effect.gen(function* measure() {
    let expired = false;
    const start = yield* Clock.monotonicTimeNanos;
    const result = yield* read.pipe(
      Effect.timeoutOrElse({
        duration: deadline,
        orElse: () => {
          expired = true;
          return Effect.fail(new PlanTimeout());
        },
      }),
      Effect.result
    );
    const elapsed =
      Number((yield* Clock.monotonicTimeNanos) - start) / 1_000_000;
    if (Result.isFailure(result)) {
      if (result.failure instanceof PlanTimeout) {
        observe?.({ elapsed, deadline: expired, ready: false });
      }
      return yield* Effect.fail(result.failure);
    }
    const { projection } = result.success;
    const rows = projection.stages[0]?.providers;
    const now = yield* Clock.currentTimeMillis;
    const ready =
      cutoff.capture !== null &&
      projection.asOf === cutoff.capture &&
      now >= cutoff.capture &&
      now - cutoff.capture < DEFAULT_MAX_SAMPLE_GAP_MS &&
      rows !== undefined &&
      rows.length > 0 &&
      // A pool with large requests is planned in full, though it has no number.
      rows.every(
        (row) => row.quality === "ready" || row.reason === largeRequests
      );
    observe?.({ elapsed, deadline: false, ready });
    return result.success;
  });

export const alarmEvidence = (
  projection: Projection,
  breaches: ReadonlySet<string>,
  limit: number | null
) => {
  const [stage] = projection.stages;
  return {
    projection,
    breaches: [...breaches],
    overBudget:
      stage !== undefined && limit !== null && exceedsBudget(stage, limit),
  };
};

export const monitorPlan = (limit: number | null, cutoff: PlanningCutoff) =>
  plan({ teamSizes: [] }, "scheduled", cutoff).pipe(
    Effect.mapError((failure) =>
      SqlError.isSqlError(failure) &&
      failure.reason._tag === "StatementTimeoutError"
        ? new PlanTimeout()
        : failure
    ),
    Effect.map(({ belowReserve, breaches, nearReserve, projection }) => ({
      ...alarmEvidence(projection, breaches, limit),
      belowReserve,
      nearReserve,
    }))
  );
