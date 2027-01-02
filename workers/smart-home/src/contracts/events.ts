// The home's one event: an entity's state changed.
import { Schema } from "effect";
import { defineFunction } from "iii-effect/contract";

import { Change } from "./shapes.ts";

const Event = Schema.Struct({
  ...Change.fields,
  event_id: Schema.NonEmptyString,
});

export const onChange = defineFunction({
  description:
    "Raised when an entity's state changes, whichever backend saw it: the washer finished, a door opened, the temperature moved. Observe it with a filter on input.entity, input.kind, input.area, input.deviceClass or input.state.",
  id: "smart-home::on-change",
  title: "Home state changed",
  input: Event,
  output: Event,
  guard: { unguarded: "Raised by this worker itself; changes nothing." },
  private: true,
});
