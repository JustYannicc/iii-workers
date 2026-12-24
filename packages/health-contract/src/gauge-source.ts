import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { GaugeInput, GaugeView } from "./gauges.ts";

export class GaugeFailure extends Schema.TaggedError<GaugeFailure>()(
  "GaugeFailure",
  { reason: Schema.Literals(["refused", "busy", "timeout", "unavailable"]) }
) {}

export const gauges = defineFunction({
  callerBound: true,
  id: "watch::gauges",
  description:
    "Projected spare capacity and extra accounts needed for the current pool, by provider. For the gateway dashboard.",
  input: GaugeInput,
  output: GaugeView,
  error: GaugeFailure,
  internal: true,
  readOnly: true,
});
