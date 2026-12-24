import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { EmptyDashboardInput } from "./dashboard-input.ts";
import { PlanningStatusView } from "./planning-status.ts";

export class PlanningStatusFailure extends Schema.TaggedError<PlanningStatusFailure>()(
  "PlanningStatusFailure",
  { reason: Schema.Literals(["refused", "unavailable"]) }
) {}

export const planningStatus = defineFunction({
  callerBound: true,
  id: "watch::planning-status",
  description:
    "Read planning time and history warnings for the administrator dashboard.",
  input: EmptyDashboardInput,
  output: PlanningStatusView,
  error: PlanningStatusFailure,
  internal: true,
  observable: false,
  readOnly: true,
});
