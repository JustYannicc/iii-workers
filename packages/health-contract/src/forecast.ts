/* oxlint-disable max-classes-per-file -- the three ways the forecast refuses, a line each. */
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import {
  ForecastAdditionLimit,
  ForecastInput,
  ForecastView,
} from "./forecast-view.ts";

// Fixed text: none names the caller, the sizes asked or anything read.
export class ForecastUnavailable extends Schema.TaggedError<ForecastUnavailable>()(
  "ForecastUnavailable",
  { message: Schema.Literal("Capacity forecast unavailable") }
) {}

export class ForecastRefused extends Schema.TaggedError<ForecastRefused>()(
  "ForecastRefused",
  { message: Schema.Literal("watch::forecast answers the gateway only") }
) {}

// One read runs at a time; another asks again later instead of queueing.
export class ForecastBusy extends Schema.TaggedError<ForecastBusy>()(
  "ForecastBusy",
  { message: Schema.Literal("A capacity forecast is already being read") }
) {}

export const forecast = defineFunction({
  callerBound: true,
  description:
    "The pool's capacity forecast from Watch's planner: per provider, the accounts current enrolment needs and what each asked addition of people would need, with cost. For the gateway's dashboard.",
  error: Schema.Union([
    ForecastUnavailable,
    ForecastRefused,
    ForecastBusy,
    ForecastAdditionLimit,
  ]),
  id: "watch::forecast",
  input: ForecastInput,
  internal: true,
  output: ForecastView,
  readOnly: true,
});
