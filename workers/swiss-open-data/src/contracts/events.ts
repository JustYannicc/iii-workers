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
    "Raised once for each new MeteoSwiss warning, with the postcodes it covers. Observe it with a filter on input.postcodes or input.level to be told of a warning for a place, and observe swiss-open-data::on-check-state too, or a check that fails looks like fine weather. It is checked every watch_warnings_minutes while something observes it, never when that setting is 0, and only what is new after the first check is raised. A new warning of level 1, the lowest, can come up to six hours late.",
  id: "swiss-open-data::on-warning",
  input: WarningEvent,
  output: WarningEvent,
  private: true,
});

export const onDisruption = defineFunction({
  description:
    "Raised once for each new notice in SBB's rail traffic information, with the lines it names. That list can stand still for weeks, and then nothing is raised whatever happens on the railway: swiss-open-data::transit::disruptions says whether it does now, and swiss-open-data::on-check-state tells it. Observe it with a filter on input.lines to be told of a disruption on a line. It is checked every watch_disruptions_minutes while something observes it, never when that setting is 0, and only what is new after the first check is raised.",
  id: "swiss-open-data::on-disruption",
  input: Disruption,
  output: Disruption,
  private: true,
});

export const CheckState = Schema.Struct({
  event_id: Schema.String.annotate({
    description: "The same for the same news: a repeat can be passed over.",
  }),
  watches: Schema.Literals([onWarning.id, onDisruption.id]).annotate({
    description: "The event whose checks this is about.",
  }),
  working: Schema.Boolean.annotate({
    description:
      "False: that event can't be raised at the moment, whatever happens. True: it can again.",
  }),
  failing_since: Schema.String.annotate({
    description: "When the first check failed (UTC).",
  }),
  last_read: Schema.NullOr(Schema.String).annotate({
    description:
      "When the source was last read successfully (UTC); null when that isn't known.",
  }),
  text: Schema.String.annotate({
    description:
      "What to tell the person. It is never a warning, and never an all-clear.",
  }),
});
export type CheckState = typeof CheckState.Type;

export const onCheckState = defineFunction({
  description:
    "Raised once when iii can't tell of new weather warnings or disruptions any more, and once when it can again, so that silence isn't taken for good news. It says nothing about the weather or the railway itself. For warnings it comes once checks have failed for half an hour and the last one that worked is an hour old; for disruptions also when SBB's list stands still. Observe it beside swiss-open-data::on-warning or swiss-open-data::on-disruption, with a filter on input.watches: only while something observes one of those is anything checked.",
  id: "swiss-open-data::on-check-state",
  input: CheckState,
  output: CheckState,
  private: true,
});
