import type { UsageForecast } from "../../../src/history-contract.ts";
import { weekBars } from "./summary-forecast-status.ts";
import { formatDayMonth } from "./summary-format.ts";

const barWidth = 18;
const barStep = 25;
const barHeight = 46;

/** Recent weeks as bars, then this week (so far, solid) and next as dotted forecasts with ranges. */
export const WeekBars = function WeekBars({
  forecast,
  color,
}: {
  forecast: Extract<UsageForecast, { status: "available" }>;
  color: string;
}) {
  const { bars, max } = weekBars(forecast);
  const scale = (value: number) =>
    max > 0 ? (value / max) * (barHeight - 6) : 0;
  const ahead = [forecast.thisWeek, forecast.nextWeek];
  const first = bars.length;
  return (
    // lint-allow no-inline-svg — data marks are drawn in this SVG.
    <svg
      aria-hidden="true"
      width={(first + 2) * barStep}
      height={barHeight + 12}
      viewBox={`0 0 ${(first + 2) * barStep} ${barHeight + 12}`}
      // A narrow column scales the bars down evenly instead of clipping them.
      className="pool-week-bars"
    >
      {bars.map((bar, index) =>
        bar.value === null ? null : (
          <rect
            key={bar.week}
            x={index * barStep}
            y={barHeight - scale(bar.value)}
            width={barWidth}
            height={scale(bar.value)}
            fill={color}
            opacity={bar.training ? 1 : 0.45}
          />
        )
      )}
      {ahead.map((week, offset) => {
        const x = (first + offset) * barStep;
        return (
          <g key={week.from}>
            {week.low !== null && week.high !== null && (
              <rect
                x={x}
                y={barHeight - scale(week.high)}
                width={barWidth}
                height={Math.max(0, scale(week.high) - scale(week.low))}
                fill="currentColor"
                fillOpacity={0.12}
              />
            )}
            {offset === 0 && week.actual !== null && (
              <rect
                x={x}
                y={barHeight - scale(week.actual)}
                width={barWidth}
                height={scale(week.actual)}
                fill={color}
              />
            )}
            {week.median !== null && (
              <line
                x1={x}
                x2={x + barWidth}
                y1={barHeight - scale(week.median)}
                y2={barHeight - scale(week.median)}
                stroke="currentColor"
                strokeDasharray="2 2"
              />
            )}
          </g>
        );
      })}
      {bars[0] && (
        <text x={0} y={barHeight + 11} className="pool-week-bars-label">
          {formatDayMonth(bars[0].week)}
        </text>
      )}
      <text
        x={first * barStep}
        y={barHeight + 11}
        className="pool-week-bars-label"
      >
        this · next
      </text>
    </svg>
  );
};
