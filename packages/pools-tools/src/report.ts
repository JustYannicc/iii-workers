import * as Schema from "effect/Schema";

const numberOrUnknown = Schema.NullOr(
  Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))
);

export const ToolWeekSchema = Schema.Struct({
  week: Schema.String,
  count: numberOrUnknown,
  failures: numberOrUnknown,
  recognized: numberOrUnknown,
  actions: Schema.Array(
    Schema.Struct({
      connector: Schema.String,
      action: Schema.String,
      count: Schema.Int,
      failures: numberOrUnknown,
    })
  ),
});
export type ToolWeek = typeof ToolWeekSchema.Type;

export const ToolReport = Schema.Struct({
  clients: Schema.Array(Schema.String),
  weeks: Schema.Array(ToolWeekSchema),
});
export type ToolReportData = typeof ToolReport.Type;
