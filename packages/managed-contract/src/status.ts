// What the worker offers over iii: one control-only status read. Team model traffic never goes
// over iii; the ordinary Gateway relays it to the worker's private socket.
import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export const Reason = Schema.Literals([
  "starting",
  "access_unavailable",
  "ledger_unavailable",
  "busy",
  "draining",
  "stopped",
]).annotate({
  description:
    "Why the worker is not ready: starting (recovering or waiting for accounts), access_unavailable, ledger_unavailable, busy (its own check was too slow, although it still saves requests), draining (shutting down) or stopped (stopped after a write it could not resolve; the next owner recovers)",
});

const fields = Schema.Struct({
  protocol: Schema.Literal(1).annotate({
    description: "The status protocol version",
  }),
  ready: Schema.Boolean.annotate({
    description: "Whether the worker would admit team traffic now",
  }),
  reason: Schema.optionalKey(Reason),
});

// Even a count of one can identify someone working. Keep extra keys
// visible to the check so the decoder refuses them instead of dropping them.
export const Status: Schema.Codec<typeof fields.Type> = Schema.StructWithRest(
  fields,
  [Schema.Record(Schema.String, Schema.Unknown)]
).check(Schema.isPropertyNames(Schema.Literals(Object.keys(fields.fields))));

export const status = defineFunction({
  description:
    "Says whether the worker would admit team model traffic now, and if not, why, as a closed reason. Carries no identity, count or label. The ordinary Gateway polls it to refuse requests before handing them over; it can veto, never admit.",
  id: "pools::status",
  input: Schema.Struct({}),
  output: Status,
  readOnly: true,
});
