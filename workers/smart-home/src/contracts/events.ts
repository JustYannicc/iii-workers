// The home's one event: an entity's state changed.
import { defineFunction } from "iii-effect/contract";

import { Change } from "./shapes.ts";

export const onChange = defineFunction({
  description:
    "Raised when an entity's state changes, whichever backend saw it: the washer finished, a door opened, the temperature moved. Observe it with a filter on input.entity, input.kind, input.area, input.deviceClass or input.state.",
  id: "smart-home::on-change",
  input: Change,
  output: Change,
  guard: { unguarded: "Raised by this worker itself; changes nothing." },
  private: true,
});
