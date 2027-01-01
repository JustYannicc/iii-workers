/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The events this worker raises. Observe one with a filter to hear about what matters to you:
// a warning for your postcode (`input.postcodes` `$any` `$eq` "3011"), a disruption on your line
// (`input.lines` `$any` `$eq` "S12"). Observing one is what starts its checks; a setting says how
// often (watch_warnings_minutes, watch_disruptions_minutes), and 0 there stops them.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Disruption } from "./transit.ts";
import { Warning } from "./weather.ts";

export const WarningEvent = Schema.Struct({
  ...Warning.fields,
  postcodes: Schema.Array(Schema.String).annotate({
    description: "Every postcode whose centre lies in the warning's area.",
  }),
});
export type WarningEvent = typeof WarningEvent.Type;

export const onWarning = defineFunction({
  description:
    "Raised once for each new MeteoSwiss warning, with the postcodes it covers. Observe it with a filter on input.postcodes or input.level to be told of a warning for a place. It is checked every watch_warnings_minutes while something observes it, never when that setting is 0, and only what is new after the first check is raised.",
  id: "swiss-open-data::on-warning",
  input: WarningEvent,
  output: WarningEvent,
  private: true,
});

export const onDisruption = defineFunction({
  description:
    "Raised once for each new notice in SBB's rail traffic information, with the lines it names. That list can stand still for weeks, and then nothing is raised whatever happens on the railway: swiss-open-data::transit::disruptions says whether it does now. Observe it with a filter on input.lines to be told of a disruption on a line. It is checked every watch_disruptions_minutes while something observes it, never when that setting is 0, and only what is new after the first check is raised.",
  id: "swiss-open-data::on-disruption",
  input: Disruption,
  output: Disruption,
  private: true,
});
