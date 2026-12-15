// gateway::capacity::runway: when each vendor's accounts run dry at the pace they are used.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

import { UnknownInstance } from "./failures.ts";

const Instant = Schema.String;

export class CapacityReadFailure extends Schema.TaggedError<CapacityReadFailure>()(
  "CapacityReadFailure",
  { message: Schema.String }
) {}

const RunwayAccount = Schema.Struct({
  available: Schema.Boolean,
  label: Schema.String,
  resetsAt: Schema.optionalKey(Instant),
  usedPercent: Schema.optionalKey(Schema.Finite),
});

const Runway = Schema.Struct({
  accounts: Schema.Array(RunwayAccount),
  backAt: Schema.optionalKey(Instant).annotate({
    description: "When the first window resets after the accounts run dry",
  }),
  dryAt: Schema.optionalKey(Instant).annotate({
    description:
      "When every account of this kind is used up at the recent pace, with the windows that reset before then given back",
  }),
  kind: Schema.String.annotate({
    description: "The kind of account, such as claude or codex",
  }),
  leftPercent: Schema.Finite.annotate({
    description:
      "What is left now over the available accounts, in percentage points of one account's longest window",
  }),
  paceHours: Schema.Int,
  pacePercentPerHour: Schema.optionalKey(Schema.Finite).annotate({
    description:
      "Percentage points of one account's longest window used per hour, summed over the accounts of this kind",
  }),
  reason: Schema.optionalKey(Schema.String),
  samples: Schema.Int,
  status: Schema.Literals(["runs-dry", "lasts", "unknown"]),
});

export const capacityRunway = defineFunction({
  description:
    "When each kind of account (claude, codex, …) runs dry at the pace it has been used over the last hours: the time, when capacity comes back, and each account's longest window. Read from readings the gateway takes every few minutes; none until there are two readings 20 minutes apart.",
  error: Schema.Union([UnknownInstance, CapacityReadFailure]),
  id: "gateway::capacity::runway",
  input: Schema.Struct({
    instance: Schema.optionalKey(Schema.String),
    kind: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    calculatedAt: Instant,
    instance: Schema.String,
    kinds: Schema.Array(Runway),
  }),
  readOnly: true,
});

export const capacitySample = defineFunction({
  description:
    "Reads every account's limits of each instance and keeps the reading for gateway::capacity::runway. The gateway's own timer calls it.",
  error: Schema.Union([CapacityReadFailure]),
  id: "gateway::capacity::sample",
  input: Schema.Struct({}),
  internal: true,
  // Keeps the worker's own readings; reads the proxy, writes nothing to it, costs nothing.
  onBehalf: "nobody_else",
  output: Schema.Struct({ accounts: Schema.Int, instances: Schema.Int }),
});
