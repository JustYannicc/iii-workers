import { Effect, Schema } from "effect";
import { SqlError } from "effect/sql";

import type { WatchUnavailable } from "./failure.ts";
import { exceedsBudget } from "./projection.ts";
import type { PlanningCutoff } from "./queries.ts";
import { plan } from "./queries.ts";
import { Projection } from "./report.ts";
import type { PlanTooLarge } from "./stored-reading.ts";

// Private reply only. The serialized stage loses the exact annual cost,
// so the thread must make the comparison before posting it.
export const MonitorReply = Schema.Struct({
  projection: Projection,
  breaches: Schema.Array(Schema.String),
  overBudget: Schema.Boolean,
});

export class PlanTimeout extends Schema.TaggedError<PlanTimeout>()(
  "PlanTimeout",
  {}
) {}

export type MonitorRead = (
  limit: number | null,
  cutoff: PlanningCutoff
) => Effect.Effect<
  {
    readonly projection: Projection;
    readonly breaches: ReadonlySet<string>;
    readonly overBudget: boolean;
  },
  WatchUnavailable | PlanTooLarge | PlanTimeout
>;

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
    Effect.map(({ projection, breaches }) =>
      alarmEvidence(projection, breaches, limit)
    )
  );
