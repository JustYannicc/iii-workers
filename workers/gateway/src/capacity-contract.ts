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

const Outlook = Schema.Struct({
  validUntil: Instant.annotate({
    description:
      "Until when it can be believed without another reading: two capacitySampleMinutes after the last one",
  }),
  backAt: Schema.optionalKey(Instant).annotate({
    description: "The first renewal after `to`",
  }),
  from: Schema.optionalKey(Instant).annotate({
    description: "The earliest time at which nothing is left",
  }),
  minutes: Schema.optionalKey(Schema.Finite).annotate({
    description: "How long the limit is, where every account's is the same",
  }),
  paces: Schema.Array(Schema.Int).annotate({
    description:
      "The paces that could be read, by how many hours they look back: 3, 24 and 168",
  }),
  status: Schema.Literals(["runs-out", "may-run-out", "lasts"]).annotate({
    description:
      "Within 72 hours. runs-out: every pace uses the limit up, two of them at least. may-run-out: only one can be read and does, or another does not. lasts: none of two or more does",
  }),
  to: Schema.optionalKey(Instant).annotate({
    description:
      "The latest time by these paces. Absent where one of them lasts longer than 72 hours",
  }),
  unread: Schema.Int.annotate({
    description:
      "Accounts without a reading of the last hours; each counts as if nothing of it were used",
  }),
});

/** Why there is no outlook. */
export const NoOutlook = Schema.Literals([
  "too-little-read",
  "accounts-unread",
  "not-read-lately",
  "account-changed",
]);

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
  noOutlook: Schema.optionalKey(NoOutlook).annotate({
    description:
      "Why `outlook` is absent. too-little-read: fewer than two paces can be read, the second after about 12 hours of readings. accounts-unread: nobody has read one that decides it. not-read-lately: the last reading is older than two capacitySampleMinutes. account-changed: an account changed since the last reading. Absent too where nothing is left or no account can be used",
  }),
  outlook: Schema.optionalKey(Outlook).annotate({
    description:
      "Whether the longest limit of all usable accounts is used up within 72 hours, by the paces of the last 3 hours, 24 hours and 7 days. Absent while too little was read to say, while nothing is left, and once the last reading is old",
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
    readAt: Schema.optionalKey(Instant).annotate({
      description: "When the accounts were last read",
    }),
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
