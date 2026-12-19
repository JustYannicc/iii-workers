import * as Schema from "effect/Schema";

const Amount = Schema.NullOr(Schema.Finite);
const TotalsSchema = Schema.Struct({
  attempts: Schema.Int,
  requests: Schema.Int,
  failures: Schema.Int,
  throttles: Schema.Int,
  blocked: Schema.Int,
  input: Amount,
  output: Amount,
  cacheRead: Amount,
  cacheWrite: Amount,
  peakStreams: Amount,
  cacheShare: Amount,
  errorRate: Amount,
  p50Ms: Amount,
  p95Ms: Amount,
  p95WaitMs: Amount,
  tokensPerSecond: Amount,
  actualUsd: Amount,
  estimatedUsd: Amount,
  allFreshUsd: Schema.optionalKey(Amount),
  cacheSavingsUsd: Schema.optionalKey(Amount),
  stalePrices: Schema.Boolean,
});
export { TotalsSchema as Totals };
export type Totals = typeof TotalsSchema.Type;
const PeriodSchema = Schema.Struct({
  from: Schema.Int,
  to: Schema.Int,
  state: Schema.Literals(["complete", "missing", "suppressed"]),
  pool: Schema.NullOr(TotalsSchema),
  personDays: Amount,
  teams: Schema.Array(
    Schema.Struct({ team: Schema.String, totals: TotalsSchema })
  ),
  models: Schema.Array(
    Schema.Struct({
      provider: Schema.String,
      model: Schema.String,
      totals: TotalsSchema,
    })
  ),
});
export { PeriodSchema as Period };
export type Period = typeof PeriodSchema.Type;
const Requests = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));
const ReportSchema = Schema.Struct({
  zone: Schema.String,
  current: PeriodSchema,
  previous: PeriodSchema,
  unequalExposure: Schema.Boolean,
  weeklyPeakRequests: Schema.optionalKey(
    Schema.Struct({
      previous: Requests,
      current: Requests,
    })
  ),
});
export { ReportSchema as Report };
export type Report = typeof ReportSchema.Type;
