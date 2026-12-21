import { Effect, Schema } from "effect";

import type { WatchUnavailable } from "./failure.ts";
import { exceedsBudget } from "./projection.ts";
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

export type MonitorRead = (limit: number | null) => Effect.Effect<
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

export const monitorPlan = (limit: number | null) =>
  plan({ teamSizes: [] }, "scheduled").pipe(
    Effect.map(({ projection, breaches }) =>
      alarmEvidence(projection, breaches, limit)
    )
  );
