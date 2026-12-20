import * as Schema from "effect/Schema";
import { defineFunction } from "iii-effect/contract";

export const EstimateReason = Schema.Literals([
  "client_cancelled",
  "usage_unreadable",
  "unknown_price",
  "unknown_model",
  "unknown_limits",
]);
export type Reason = typeof EstimateReason.Type;

const count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const spent = {
  requests: count,
  tokens: Schema.NullOr(count),
  costUsd: Schema.NullOr(Schema.Finite),
};

export const Reasons = Schema.Struct({
  client_cancelled: count,
  usage_unreadable: count,
  unknown_price: count,
  unknown_model: count,
  unknown_limits: count,
});

export const priceStatus = {
  pricesStale: Schema.optionalKey(Schema.Literal(true)),
  pricesSince: Schema.optionalKey(Schema.NullOr(Schema.String)),
};

const summary = {
  ...priceStatus,
  period: Schema.Literal("day"),
  timeZone: Schema.String,
  limits: Schema.Struct({
    requests: Schema.optionalKey(count),
    tokens: Schema.optionalKey(count),
    costUsd: Schema.optionalKey(Schema.Finite),
  }),
  resetsAt: Schema.String,
  measured: Schema.Struct(spent),
  estimated: Schema.Struct({ ...spent, byReason: Reasons }),
  pending: count,
  exhausted: Schema.Boolean,
};
const Summary = Schema.Struct(summary);
export type CapSummary = typeof Summary.Type;

export class CapReadFailure extends Schema.TaggedError<CapReadFailure>()(
  "CapReadFailure",
  {
    message: Schema.String,
  }
) {}

export const capsList = defineFunction({
  id: "gateway::caps::list",
  description:
    "Daily limits and measured and estimated spend by client label. A null amount means the allowance cannot be bounded.",
  input: Schema.Struct({}),
  output: Schema.Struct({
    caps: Schema.Array(Schema.Struct({ label: Schema.String, ...summary })),
  }),
  error: CapReadFailure,
  readOnly: true,
});
