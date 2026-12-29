/* oxlint-disable complexity, no-nested-ternary, no-non-null-assertion -- keep the plot and its guarded forecast band together. */

import { readerFormat } from "./moments.ts";
import type { PoolUsageSummaryResult } from "./pool-types.ts";
import {
  axisTicks,
  chartAnnotations,
  chartForecast,
  forecastNote,
  tickEvery,
} from "./summary-chart-model.ts";
import { chartInks, useChartWidth } from "./summary-chart-style.ts";
import {
  formatDay,
  formatDayMonth,
  formatMetric,
  formatShort,
  formatWeekday,
  metricLabel,
} from "./summary-format.ts";
import { dayTotal, stack } from "./summary-model.ts";
import type { Breakdown, Metric } from "./summary-model.ts";

const clockFormat = new Intl.DateTimeFormat(readerFormat.locale, {
  timeZone: readerFormat.timeZone,
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
});

export const SummaryChart = function SummaryChart({
  summary,
  by,
  metric,
  name,
  hasHistory,
  isAhead,
}: {
  /** Whether the days after the last one are still to come, and a forecast has a place. */
  isAhead: boolean;
  hasHistory: boolean;
  summary: PoolUsageSummaryResult;
  by: Breakdown;
  metric: Metric;
  name: (provider: string | null) => string;
}) {
  const [frame, width] = useChartWidth();
  const groups =
    by === "model" ? (summary.models?.groups ?? []) : summary.daily;
  const modelsMissing =
    by === "model" && summary.models?.status !== "available";
  const { keys, days } = stack(groups, by, metric, {
    timezone: summary.timezone,
    from: summary.from,
    to: summary.to,
    knownDays: summary.historyCoverage.knownDays,
  });
  const colors = chartInks(summary, by, keys);
  const ahead = chartForecast(summary, metric, days);
  const band =
    ahead.length > 0 &&
    ahead.every((day) => day.low !== null && day.high !== null);
  const note = forecastNote(summary, metric, band, hasHistory);
  const narrow = width > 0 && width < 560;
  const label = `${metricLabel[metric]} per day by ${by === "model" ? "model" : "lab"}`;
  const legend = keys.filter((_, index) =>
    days.some((day) => (day.values[index] ?? 0) > 0)
  );
  const shown = legend.length > 0 ? legend : keys;
  const H = narrow ? 200 : 260;
  const padL = 44;
  const padR = 8;
  const padT = 22;
  const padB = 24;
  const columns = days.length + ahead.length;
  const top = Math.max(
    ...days.map((day) => dayTotal(day) ?? 0),
    ...ahead.map((day) => day.high ?? day.median)
  );
  const ticks = axisTicks(top);
  const max = ticks.at(-1) ?? 1;
  const cw = width > 0 && columns > 0 ? (width - padL - padR) / columns : 0;
  const bw = Math.max(1, cw * 0.72);
  const y = (value: number) => padT + (H - padT - padB) * (1 - value / max);
  const x = (column: number) => padL + column * cw;
  // A phone fits half as many date labels.
  const every = tickEvery(columns) * (narrow ? 2 : 1);
  const annotations = narrow ? [] : chartAnnotations(summary, days);
  return (
    <section
      aria-labelledby="usage-chart-heading"
      className="pool-chart-section"
    >
      <h2 id="usage-chart-heading" className="pool-screen-reader-only">
        {label}
      </h2>
      <div className="pool-chart-card">
        <div className="pool-chart-key">
          <ul aria-label="Legend" className="pool-chart-series">
            {shown.map((key) => (
              <li key={key ?? "none"} className="pool-chart-key-item">
                <span
                  aria-hidden="true"
                  className="pool-chart-swatch"
                  style={{ background: colors[keys.indexOf(key)] }}
                />
                {by === "provider" ? name(key) : (key ?? "Unknown model")}
              </li>
            ))}
          </ul>
          {isAhead && (
            <span className="pool-chart-key-item">
              <span aria-hidden="true" className="pool-chart-projection-key" />
              {note}
            </span>
          )}
        </div>
        <div ref={frame}>
          {modelsMissing ? (
            <p className="pool-chart-empty">
              {summary.models?.reason ??
                "Models aren't available for this range."}
            </p>
          ) : days.length === 0 ? (
            <p className="pool-chart-empty">No requests in this range.</p>
          ) : width === 0 ? (
            <div aria-hidden="true" style={{ height: H }} />
          ) : (
            // lint-allow no-inline-svg — data marks are drawn in this SVG.
            <svg
              role="img"
              aria-label={`${label}, ${days.length} days${ahead.length ? `, then a ${ahead.length}-day forecast${band ? " with its 80% range" : ""}` : ""}`}
              // The frame's width, never a pixel width: after a shrink a stale one overflows the
              // frame, and scrolls the page sideways, until the observer reports the new width.
              width="100%"
              height={H}
              className="pool-chart-image"
            >
              {ticks.map((value, index) => (
                <g key={value}>
                  <line
                    x1={padL}
                    x2={width - padR}
                    y1={y(value)}
                    y2={y(value)}
                    stroke="currentColor"
                    strokeOpacity={0.12}
                  />
                  <text
                    x={padL - 6}
                    y={y(value) + 3}
                    textAnchor="end"
                    fontSize={10}
                    fill="currentColor"
                  >
                    {index === 0 ? "0" : formatShort(metric, value)}
                  </text>
                </g>
              ))}
              {days.map((day, column) => {
                let sum = 0;
                return (
                  <g key={day.day} opacity={day.partial ? 0.55 : 1}>
                    <title>{`${formatWeekday(day.day)} ${formatDay(day.day)}: ${formatMetric(metric, dayTotal(day))}${day.partial ? " so far" : ""}`}</title>
                    {day.values.map((value, index) => {
                      if (value === null || value === 0) {
                        return null;
                      }
                      const y0 = y(sum);
                      sum += value;
                      const y1 = y(sum);
                      return (
                        <rect
                          key={index}
                          x={x(column) + (cw - bw) / 2}
                          y={y1}
                          width={bw}
                          height={Math.max(0, y0 - y1)}
                          fill={colors[index]}
                        />
                      );
                    })}
                  </g>
                );
              })}
              {ahead.length > 0 && (
                <g>
                  <title>{`Forecast to ${formatDay(ahead.at(-1)!.day)}${band ? ", the shaded band covers 8 in 10 outcomes" : ""}`}</title>
                  {band && (
                    <path
                      d={`M${ahead
                        .map(
                          (day, index) =>
                            `${x(days.length + index) + cw / 2},${y(day.high!)}`
                        )
                        .join(" L")} L${ahead
                        .map(
                          (day, index) =>
                            `${x(days.length + index) + cw / 2},${y(day.low!)}`
                        )
                        .toReversed()
                        .join(" L")}Z`}
                      fill="currentColor"
                      fillOpacity={0.16}
                    />
                  )}
                  <polyline
                    points={ahead
                      .map(
                        (day, index) =>
                          `${x(days.length + index) + cw / 2},${y(day.median)}`
                      )
                      .join(" ")}
                    fill="none"
                    stroke="currentColor"
                    strokeOpacity={0.85}
                    strokeDasharray="3 3"
                    strokeWidth={1.2}
                  />
                  <line
                    x1={x(days.length)}
                    x2={x(days.length)}
                    y1={padT - 8}
                    y2={H - padB}
                    stroke="currentColor"
                    strokeOpacity={0.45}
                  />
                  {width - padR - x(days.length) > 64 && (
                    <text
                      x={x(days.length) + 4}
                      y={padT - 10}
                      fontSize={10}
                      fill="currentColor"
                    >
                      forecast →
                    </text>
                  )}
                  {!narrow && (
                    <text
                      x={x(days.length) - 4}
                      y={padT - 10}
                      textAnchor="end"
                      fontSize={10}
                      fill="currentColor"
                    >
                      {clockFormat
                        .format(new Date(summary.to))
                        .replace(" at", ",")}
                    </text>
                  )}
                </g>
              )}
              {[
                ...days.map((day) => day.day),
                ...ahead.map((day) => day.day),
              ].map((day, column) =>
                column % every === 0 && column < columns - 2 ? (
                  <text
                    key={day}
                    x={x(column) + cw / 2}
                    y={H - 8}
                    textAnchor="middle"
                    fontSize={10}
                    fill="currentColor"
                  >
                    {formatDayMonth(day)}
                  </text>
                ) : null
              )}
              {annotations.map((annotation, index) => {
                const column = days.findIndex(
                  (day) => day.day === annotation.day
                );
                const ax = x(column) + cw / 2;
                return (
                  <g key={annotation.day} className="pool-danger">
                    <line
                      x1={ax}
                      x2={ax}
                      y1={padT + 2}
                      y2={H - padB}
                      stroke="currentColor"
                      strokeOpacity={0.55}
                      strokeDasharray="2 3"
                    />
                    <text
                      x={ax + 4}
                      y={padT + 10 + (index % 2) * 13}
                      fontSize={10.5}
                      fill="currentColor"
                    >
                      {annotation.text}
                    </text>
                  </g>
                );
              })}
            </svg>
          )}
        </div>
      </div>
    </section>
  );
};
