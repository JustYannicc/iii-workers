import type { UsageProjection } from "../../../src/history-contract.ts";
import { formatDayMonth, formatShort, plural } from "./summary-format.ts";
import type { Metric } from "./summary-model.ts";
import { zonedDay } from "./summary-range.ts";

const noValue: Record<Metric, string> = {
  cost: "a day so far is unpriced",
  tokens: "a day so far has no token counts",
  requests: "a day so far wasn't recorded",
};

/** The days the summary couldn't prove complete, and today, to say why a total is withheld. */
export interface ProjectionCoverage {
  readonly gapDays: readonly string[];
  readonly today: string;
  readonly timeZone?: string;
  /** When the forecast was made; earlier than the read's end, "so far" stops at that point. */
  readonly asOf?: string;
  readonly to?: string;
}

/** The last whole day a "so far" figure covers, when the forecast was made before the read's end. */
const soFarThrough = function soFarThrough(coverage?: ProjectionCoverage) {
  if (coverage?.asOf === undefined || coverage.to === undefined) {
    return null;
  }
  const asOf = Date.parse(coverage.asOf);
  // The producer forecasts as of today's start while today is still being captured.
  return asOf < Date.parse(coverage.to) - 60_000
    ? zonedDay(asOf - 1, coverage.timeZone)
    : null;
};

/**
 * Why the producer withheld a total: it does so when a day in the period has no known value. A day
 * whose capture isn't proven complete, today above all while requests still arrive, says so; only
 * otherwise is it the metric's own gap.
 */
const withheld = function withheld(
  projection: UsageProjection,
  metric: Metric,
  coverage?: ProjectionCoverage
) {
  const from = projection.from.slice(0, 10);
  const through = projection.through.slice(0, 10);
  // A forecast made as of today's start never waits on today, so today can't be the reason.
  const startOfToday = soFarThrough(coverage) !== null;
  const gaps = (coverage?.gapDays ?? []).filter(
    (day) =>
      day >= from &&
      day < through &&
      day <= (coverage?.today ?? day) &&
      !(startOfToday && day === coverage?.today)
  );
  if (coverage !== undefined && gaps.includes(coverage.today)) {
    return "shows once today is fully recorded";
  }
  if (gaps.length > 0) {
    return `${plural(gaps.length, "day", "days")} in it ${gaps.length === 1 ? "isn't" : "aren't"} fully recorded`;
  }
  return noValue[metric];
};

/** "~$13.0k" over "$10.2k – $15.8k · $3.9k so far"; a withheld range or total is left out. */
export const projectionLines = function projectionLines(
  projection: UsageProjection,
  metric: Metric,
  coverage?: ProjectionCoverage,
  locale?: string
) {
  if (projection.median === null) {
    return { value: "—", detail: withheld(projection, metric, coverage) };
  }
  const range =
    projection.low !== null && projection.high !== null
      ? `${formatShort(metric, projection.low)} – ${formatShort(metric, projection.high)}`
      : null;
  const through = soFarThrough(coverage);
  const soFar =
    projection.actual !== null && projection.actual > 0
      ? `${formatShort(metric, projection.actual)} so far${through === null ? "" : `, to ${formatDayMonth(through, undefined, locale)}`}`
      : null;
  return {
    value: `~${formatShort(metric, projection.median)}`,
    detail: [range, soFar].filter(Boolean).join(" · "),
  };
};
