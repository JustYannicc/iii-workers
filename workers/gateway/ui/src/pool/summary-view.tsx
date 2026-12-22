import { uiClasses } from "@iii-dev/console-ui";
import type { ReactNode } from "react";

import { Button } from "./controls.tsx";
import { EnoughAccounts } from "./enough-accounts-view.tsx";
import { enoughRows } from "./enough-accounts.ts";
import { labIdentity } from "./lab-name.ts";
import type { PoolView, Provider, SummaryControls } from "./pool-types.ts";
import { SummaryBreakdown } from "./summary-breakdown.tsx";
import { SummaryChart } from "./summary-chart.tsx";
import type { SummaryState } from "./summary-data.ts";
import { SummaryForecasts } from "./summary-forecast.tsx";
import { formatDayMonth } from "./summary-format.ts";
import { Header, Incident } from "./summary-header.tsx";
import { Kpis } from "./summary-kpis.tsx";
import { Legend } from "./summary-legend.tsx";
import { calendarDays } from "./summary-model.ts";
import type { Breakdown } from "./summary-model.ts";
import { summaryLabName } from "./summary-names.ts";
import { sinceOption } from "./summary-range.ts";
import { WeeklyGauges } from "./weekly-gauges.tsx";

const availableSummary = (summary: SummaryState["summary"] | undefined) =>
  summary?.ok === true ? summary.value : undefined;

export const SummaryOverview = function SummaryOverview({
  live,
  accountsCurrent,
  state,
  shownBy,
  updating,
  controls,
  view,
  providers,
  now,
  onRetry,
  onHistory,
  onOpenLab,
  noHistory,
  onOpenAdd,
  readError,
  showIncidents,
}: {
  live?: ReactNode;
  accountsCurrent: boolean;
  state: SummaryState | undefined;
  shownBy: Breakdown;
  updating: boolean;
  controls: SummaryControls;
  view: PoolView | undefined;
  providers: readonly Provider[];
  now: number;
  onRetry: () => void;
  onHistory: () => void;
  onOpenLab: (lab: string) => void;
  noHistory: boolean;
  onOpenAdd: () => void;
  readError: string | null;
  showIncidents: boolean;
}) {
  const summary = state?.summary;
  const rows =
    view &&
    enoughRows(
      view,
      state?.capacity,
      availableSummary(summary),
      now,
      readError !== null,
      noHistory
    );
  const name = (provider: string | null) => summaryLabName(providers, provider);
  return (
    <>
      {readError !== null && (
        <div className="pool-read-error">
          <span className="pool-danger">{readError}</span>
          <Button size="sm" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </div>
      )}
      <Header
        controls={controls}
        updating={updating}
        since={
          summary?.ok === true
            ? sinceOption(
                summary.value.retainedFirstAt,
                now,
                summary.value.timezone
              )
            : null
        }
        bounds={state?.bounds}
        now={now}
      />
      {summary?.ok === true && (
        <Incident
          summary={summary.value}
          clock={now}
          onHistory={onHistory}
          open={showIncidents}
        />
      )}
      {noHistory && (
        <output className="pool-caption pool-status">
          No history imported yet
        </output>
      )}
      {live}
      {view && (
        <WeeklyGauges
          current={accountsCurrent}
          rows={rows}
          view={view}
          now={now}
          onOpenLab={onOpenLab}
        />
      )}
      {summary === undefined && readError === null && (
        <div aria-hidden="true" className="pool-summary-loading">
          <div className={`pool-summary-loading-kpis ${uiClasses.pulse}`} />
          <div className={`pool-summary-loading-chart ${uiClasses.pulse}`} />
        </div>
      )}
      {summary?.ok === true && (
        <div data-summary-as-of={summary.value.asOf ?? ""}>
          <Legend summary={summary.value} />
          <Kpis
            summary={summary.value}
            metric={controls.metric}
            period={
              controls.range.kind === "since"
                ? `since ${formatDayMonth(summary.value.from, summary.value.timezone)}`
                : `last ${calendarDays(summary.value.from, summary.value.to, summary.value.timezone).length} days`
            }
          />
          <SummaryChart
            hasHistory={!noHistory}
            summary={summary.value}
            by={shownBy}
            metric={controls.metric}
            name={name}
          />
          <SummaryBreakdown
            summary={summary.value}
            by={shownBy}
            now={now}
            metric={controls.metric}
            view={view}
            name={name}
          />
          <SummaryForecasts
            summary={summary.value}
            metric={controls.metric}
            name={name}
            hasHistory={!noHistory}
            error={state?.forecastError}
            lab={(provider) => labIdentity(providers, provider)}
          />
        </div>
      )}
      <EnoughAccounts
        onOpenLab={onOpenLab}
        rows={rows}
        onOpenAdd={onOpenAdd}
        view={view}
        now={now}
      />
    </>
  );
};
