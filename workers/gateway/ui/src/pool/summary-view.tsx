import { uiClasses } from "@iii-dev/console-ui";
import type { ReactNode } from "react";

import { Button } from "./controls.tsx";
import { EnoughAccounts } from "./enough-accounts-view.tsx";
import { enoughRows } from "./enough-accounts.ts";
import { labIdentity } from "./lab-name.ts";
import type {
  PoolUsageSummaryResult,
  PoolView,
  Provider,
  SummaryControls,
} from "./pool-types.ts";
import { SummaryBreakdown } from "./summary-breakdown.tsx";
import { SummaryChart } from "./summary-chart.tsx";
import type { SummaryState } from "./summary-data.ts";
import { SummaryForecasts } from "./summary-forecast.tsx";
import { formatDayMonth } from "./summary-format.ts";
import { Header, HistorySetup, Incident } from "./summary-header.tsx";
import { Kpis } from "./summary-kpis.tsx";
import { Legend } from "./summary-legend.tsx";
import { calendarDays } from "./summary-model.ts";
import type { Breakdown } from "./summary-model.ts";
import { summaryLabName } from "./summary-names.ts";
import { sinceOption } from "./summary-range.ts";
import { WeeklyGauges } from "./weekly-gauges.tsx";

const availableSummary = (summary: SummaryState["summary"] | undefined) =>
  summary?.ok === true ? summary.value : undefined;

/** Until when the history was fetched, when nothing newer is. */
const endOf = (state: SummaryState | undefined) =>
  state?.status.ok === true ? state.status.value.endedAt : undefined;

/** The range and metric choices, and what is wrong with the recorded requests right now. */
const UsageHead = ({
  bounds,
  controls,
  endedAt,
  noHistory,
  now,
  onHistory,
  readAgo,
  showIncidents,
  summary,
  updating,
}: {
  bounds: SummaryState["bounds"] | undefined;
  controls: SummaryControls;
  endedAt: string | undefined;
  noHistory: boolean;
  now: number;
  onHistory: () => void;
  readAgo: string | undefined;
  showIncidents: boolean;
  summary: PoolUsageSummaryResult | undefined;
  updating: boolean;
}) => (
  <>
    <Header
      controls={controls}
      readAgo={readAgo}
      updating={updating}
      since={
        summary === undefined
          ? null
          : sinceOption(summary.retainedFirstAt, now, summary.timezone)
      }
      bounds={bounds}
      endedAt={endedAt}
      now={now}
    />
    {summary !== undefined && (
      <Incident
        summary={summary}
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
  </>
);

export const SummaryOverview = function SummaryOverview({
  live,
  accountsCurrent,
  state,
  shownBy,
  updating,
  readAgo,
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
  /** How long ago the figures were read, when the last read did not give them. */
  readAgo?: string | undefined;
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
  const notSetUp =
    state?.status.ok === true && state.status.value.configured === false;
  const summary = notSetUp ? undefined : state?.summary;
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
      {notSetUp ? (
        <HistorySetup readAgo={readAgo} updating={updating} />
      ) : (
        <UsageHead
          bounds={state?.bounds}
          controls={controls}
          endedAt={endOf(state)}
          noHistory={noHistory}
          now={now}
          onHistory={onHistory}
          readAgo={readAgo}
          showIncidents={showIncidents}
          summary={availableSummary(summary)}
          updating={updating}
        />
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
      {summary === undefined && readError === null && !notSetUp && (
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
        hasHistory={!notSetUp}
        onOpenLab={onOpenLab}
        rows={rows}
        onOpenAdd={onOpenAdd}
        view={view}
        now={now}
      />
    </>
  );
};
