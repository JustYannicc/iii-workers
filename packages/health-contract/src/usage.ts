// The dashboard's copy of Ledger's public report shape. Keep the field order
// in sync with the wire format. No worker implementation belongs in the page.
import * as Schema from "effect/Schema";

export const UsageWindow = Schema.Struct({
  days: Schema.Literals([1, 7, 30, 90]).annotate({
    description:
      "1 for the last full local day, or 7, 30 or 90 for that many full local days",
  }),
});

const totals = Schema.Struct({
  tokens: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
const period = Schema.Struct({
  from: Schema.Int,
  to: Schema.Int,
  state: Schema.Literals(["complete", "missing"]),
  enrollment: Schema.optionalKey(Schema.Literals(["unobserved", "partial"])),
  pool: Schema.NullOr(totals),
  tokensPerPersonPerDay: Schema.NullOr(Schema.Finite),
  teams: Schema.Array(
    Schema.Struct({
      team: Schema.String.check(
        Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u)
      ),
      totals,
    })
  ),
});

export const UsageView = Schema.Struct({
  zone: Schema.String,
  previous: period,
  current: period,
  unequalExposure: Schema.Boolean,
});
