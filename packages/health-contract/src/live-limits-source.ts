import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { EmptyDashboardInput } from "./dashboard-input.ts";
import { LiveLimitsView } from "./live-limits.ts";

export class LiveLimitsFailure extends Schema.TaggedError<LiveLimitsFailure>()(
  "LiveLimitsFailure",
  { reason: Schema.Literals(["refused", "unavailable"]) }
) {}

export const liveLimits = defineFunction({
  callerBound: true,
  id: "watch::live-limits",
  description:
    "Read pooled subscription balances and next resets for the administrator dashboard.",
  input: EmptyDashboardInput,
  output: LiveLimitsView,
  error: LiveLimitsFailure,
  internal: true,
  observable: false,
  readOnly: true,
});
