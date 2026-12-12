import type { ReactNode } from "react";

import type { UsageForecast } from "../../../src/history-contract.ts";
import { WeekBars } from "./forecast-bars.tsx";
import { HeatCard } from "./heat-card.tsx";
import type { LabIdentity } from "./lab-name.ts";
import { LabMark, labColor, labMarkSizes } from "./lab.tsx";
import { formatMoment } from "./moments.ts";
import type { PoolUsageSummaryResult } from "./pool-types.ts";
import { StatusChip } from "./status-chip.tsx";
import {
  confidenceChip,
  historyAwareForecastLabel,
  forecastSentence,
  methodNote,
  weekSpan,
} from "./summary-forecast-status.ts";
import { formatDayMonth, metricLabel } from "./summary-format.ts";
import { forecastFor } from "./summary-insights.ts";
import type { Metric } from "./summary-model.ts";
import { MonthCard } from "./summary-month.tsx";
import { projectionLines } from "./summary-projection.ts";
import type { ProjectionCoverage } from "./summary-projection.ts";
import { zonedDay } from "./summary-range.ts";

// Every number here is the producer's: median, range, confidence and misses. A bound it withheld is
// left out, never drawn from elapsed time.

// Beside the side column in the host's 1056 px frame (a 1280 window) the lab and bar columns narrow.
const columns = "pool-forecast-columns";

const Week = function Week({
  label,
  lines,
}: {
  label: string;
  lines: ReturnType<typeof projectionLines>;
}) {
  return (
    <div className="pool-week-values">
      <span className="pool-phone-week-label">{label}</span>
      <span className="pool-week-amount">{lines.value}</span>
      <span className="pool-week-detail">{lines.detail}</span>
    </div>
  );
};

const ForecastRow = function ForecastRow({
  mark,
  title,
  total = false,
  forecast,
  metric,
  color,
  sentence,
  coverage,
  hasHistory,
}: {
  coverage: ProjectionCoverage;
  hasHistory: boolean;
  mark: ReactNode;
  title: string;
  /** The All labs row: tinted, with "every account" under its name, as the mock draws it. */
  total?: boolean;
  forecast: UsageForecast | undefined;
  metric: Metric;
  color: string;
  sentence: string;
}) {
  const chip = confidenceChip(forecast);
  const why = (
    <div className="pool-forecast-explanation">
      {chip && (
        <StatusChip tone={chip.tone}>
          {historyAwareForecastLabel(chip.label, hasHistory)}
        </StatusChip>
      )}
      <p className="pool-caption-pretty">{sentence}</p>
    </div>
  );
  return (
    <li
      className={`${columns} pool-forecast-row ${total ? "pool-all-labs" : ""}`}
    >
      <div className="pool-forecast-lab">
        {mark}
        <div className="pool-lab-name-stack">
          <span className="pool-lab-title">{title}</span>
          {total && <span className="pool-caption">every account</span>}
        </div>
      </div>
      {forecast?.status === "available" ? (
        <>
          <Week
            label="This week"
            lines={projectionLines(forecast.thisWeek, metric, {
              ...coverage,
              asOf: forecast.calculatedAt,
            })}
          />
          <Week
            label="Next week"
            lines={projectionLines(forecast.nextWeek, metric, {
              ...coverage,
              asOf: forecast.calculatedAt,
            })}
          />
          <div className="pool-desktop-only">
            <WeekBars forecast={forecast} color={color} />
          </div>
          <div className="pool-forecast-row-explanation">{why}</div>
        </>
      ) : (
        <div className="pool-forecast-no-values">{why}</div>
      )}
    </li>
  );
};

const sumTile = (
  // The mock's sum tile: every lab together has no single lab's logo.
  <span
    aria-hidden="true"
    className={`pool-forecast-sum ${labMarkSizes.forecast}`}
  >
    Σ
  </span>
);

export const SummaryForecasts = function SummaryForecasts({
  summary,
  hasHistory,
  error,
  metric,
  name,
  lab,
}: {
  summary: PoolUsageSummaryResult;
  error?: string | undefined;
  hasHistory: boolean;
  metric: Metric;
  name: (provider: string | null) => string;
  lab: (provider: string) => LabIdentity | undefined;
}) {
  const labs = summary.forecasts.series.flatMap((series) =>
    series.provider === null ? [] : [series.provider]
  );
  const all = forecastFor(summary.forecasts, null, metric);
  const [warning] = summary.forecasts.warnings;
  const shown = [
    all,
    ...labs.map((provider) => forecastFor(summary.forecasts, provider, metric)),
  ];
  const method = shown.find((forecast) => forecast?.status === "available");
  const span =
    method?.status === "available"
      ? weekSpan(method.thisWeek.from, method.thisWeek.through)
      : null;
  const coverage = {
    gapDays: summary.historyCoverage.gapDays,
    today: zonedDay(summary.to, summary.timezone),
    timeZone: summary.timezone,
    to: summary.to,
  };
  // The 8-in-10 claim is the producer's interval, so it is made only where a range is shown.
  const ranged = shown.some(
    (forecast) =>
      forecast?.status === "available" &&
      [forecast.thisWeek, forecast.nextWeek].some(
        (week) => week.low !== null && week.high !== null
      )
  );
  return (
    <section
      aria-labelledby="forecast-heading"
      className="pool-summary-section"
    >
      <div className="pool-section-heading">
        <h2 id="forecast-heading" className="pool-section-title">
          Where it&apos;s heading
        </h2>
        <span className="pool-caption">
          From your history.{ranged ? " Ranges cover 8 in 10 outcomes." : ""}
        </span>
      </div>
      <div className="pool-forecast-layout">
        <div className="pool-forecast-card">
          <div className={`${columns} pool-forecast-column-head`}>
            <span>Lab</span>
            <span>This week{span === null ? "" : ` (${span})`}</span>
            <span>Next week</span>
            <span>Weekly {metricLabel[metric].toLowerCase()}</span>
          </div>
          <ul className="pool-grid">
            <ForecastRow
              mark={sumTile}
              title="All labs"
              total
              forecast={all}
              metric={metric}
              color="currentColor"
              sentence={error ?? forecastSentence(all, metric, "all", warning)}
              coverage={coverage}
              hasHistory={hasHistory}
            />
            {labs.map((provider) => {
              const forecast = forecastFor(summary.forecasts, provider, metric);
              return (
                <ForecastRow
                  key={provider}
                  mark={
                    <LabMark
                      provider={provider}
                      identity={lab(provider)}
                      size="forecast"
                    />
                  }
                  title={name(provider)}
                  forecast={forecast}
                  metric={metric}
                  color={labColor(provider)}
                  sentence={forecastSentence(forecast, metric, "lab")}
                  coverage={coverage}
                  hasHistory={hasHistory}
                />
              );
            })}
          </ul>
          {method?.status === "available" && (
            <p className="pool-forecast-method">
              {methodNote(
                method,
                metric,
                Date.parse(method.calculatedAt) <
                  Date.parse(summary.to) - 60_000
                  ? `from records through ${formatDayMonth(zonedDay(Date.parse(method.calculatedAt) - 1, summary.timezone))}; today is projected`
                  : formatMoment(method.calculatedAt)
              )}
            </p>
          )}
        </div>
        <div className="pool-forecast-aside">
          <MonthCard summary={summary} hasHistory={hasHistory} />
          <HeatCard summary={summary} />
        </div>
      </div>
    </section>
  );
};
