// A vendor's limit windows as the worker reports them, shared by the account list and the resets.
import * as Schema from "effect/Schema";

export const Instant = Schema.String.annotate({
  description: "An instant, ISO 8601 in UTC",
});

const Window = Schema.Struct({
  leftPercent: Schema.optionalKey(Schema.Finite),
  limitReached: Schema.optionalKey(Schema.Boolean),
  name: Schema.String.annotate({
    description:
      "The window as the vendor names it: 5h and 7d (and per-model ones such as 7d_oi) for Claude, primary and secondary (and named additional limits) for Codex",
  }),
  resetsAt: Schema.optionalKey(Instant),
  status: Schema.optionalKey(
    Schema.String.annotate({
      description:
        "The vendor's word for it, such as allowed, allowed_warning or rejected",
    })
  ),
  usedPercent: Schema.optionalKey(Schema.Finite),
  windowMinutes: Schema.optionalKey(Schema.Int),
});

export const Limits = Schema.Struct({
  observedAt: Schema.optionalKey(
    Instant.annotate({
      description:
        "When the vendor's answer these figures come from arrived. Absent: the account has not answered since the proxy started.",
    })
  ),
  signals: Schema.Record(Schema.String, Schema.String).annotate({
    description:
      "The limit headers of that answer exactly as the proxy recorded them, for fields the windows do not interpret",
  }),
  status: Schema.optionalKey(Schema.String),
  windows: Schema.Array(Window),
});
