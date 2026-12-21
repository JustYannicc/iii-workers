import * as Schema from "effect/Schema";

import { graceMs, lookup, weekMs, weekOf } from "./catalog.ts";
import type { Label } from "./catalog.ts";

export { graceMs, weekMs } from "./catalog.ts";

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

export const closedWeeks = (now: number) =>
  [4, 3, 2, 1].map((offset) => weekOf(now - graceMs - offset * weekMs));

export const reportClients = [
  "Codex (successes only)",
  "Claude Code (successes and reported failures)",
] as const;

export const unavailableWeek = (week: string): ToolWeek => ({
  week,
  count: null,
  failures: null,
  recognized: null,
  actions: [],
});

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(ToolWeekSchema),
  {
    onExcessProperty: "error",
  }
);

// Order immutable bytes by their wire labels, independent of the host locale.
const actionKey = (row: Label) => `${row.connector}/${row.action}`;
export const compareActions = (a: Label, b: Label) => {
  const left = actionKey(a);
  const right = actionKey(b);
  if (left === right) {
    return 0;
  }
  return left < right ? -1 : 1;
};

const validPartition = (
  { recognized, failures, actions }: ToolWeek,
  count: number
) => {
  if (recognized === null) {
    return actions.length === 0 && failures === null;
  }
  let named = 0;
  let errors = 0;
  let previous: Label | undefined;
  for (const row of actions) {
    if (
      row.connector === "unknown" ||
      !lookup(row.connector, row.action) ||
      (previous !== undefined && compareActions(previous, row) >= 0) ||
      row.count <= 0 ||
      (row.failures !== null && row.failures > row.count) ||
      (failures !== null && row.failures === null)
    ) {
      return false;
    }
    previous = row;
    named += row.count;
    errors += row.failures ?? 0;
  }
  if (
    named !== recognized ||
    named > count ||
    (failures !== null &&
      (errors > failures || failures - errors > count - named))
  ) {
    return false;
  }
  return true;
};

// The collector alone decides what qualifies. Accept only its compact wire
// format, including field order, so even duplicate JSON keys cannot carry data.
export const releasedWeek = (
  week: string,
  payload: string
): ToolWeek | undefined => {
  const start = Date.parse(`${week}T00:00:00Z`);
  if (
    !Number.isFinite(start) ||
    weekOf(start) !== week ||
    payload.length > 4096
  ) {
    return;
  }
  const parsed = decode(payload);
  if (parsed._tag === "None") {
    return;
  }
  const report = parsed.value;
  const { count, failures } = report;
  if (
    report.week !== week ||
    count === null ||
    count <= 0 ||
    JSON.stringify(report) !== payload ||
    (failures !== null && failures > count)
  ) {
    return;
  }
  return validPartition(report, count) ? report : undefined;
};
