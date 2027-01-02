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
import { formatDay, formatDayMonth } from "./summary-format.ts";
import { Header, HistorySetup, Incident } from "./summary-header.tsx";
import type { HistoryEnd } from "./summary-header.tsx";
import { Kpis } from "./summary-kpis.tsx";
import { Legend } from "./summary-legend.tsx";
import { calendarDays } from "./summary-model.ts";
import type { Breakdown } from "./summary-model.ts";
import { summaryLabName } from "./summary-names.ts";
import { sinceOption, untilWhen } from "./summary-range.ts";
import { WeeklyGauges } from "./weekly-gauges.tsx";

const availableSummary = (summary: SummaryState["summary"] | undefined) =>
  summary?.ok === true ? summary.value : undefined;

const endOf = (state: SummaryState | undefined): HistoryEnd | undefined => {
  const status = state?.status.ok === true ? state.status.value : undefined;
  return status?.endedAt === undefined
    ? undefined
    : { at: status.endedAt, unfinished: status.unfinished === true };
};

const dayMs = 86_400_000;
/** "This week" and "next week" are said from where the history ends, so only while that is about now. */
const canLookAhead = (ended: HistoryEnd | undefined, now: number) =>
  ended === undefined ||
  (!ended.unfinished && now - Date.parse(ended.at) < dayMs);

/** Without the forecasts, which start where the history ends, once that is in the past. */
const upToEnd = (
  summary: PoolUsageSummaryResult,
  isAhead: boolean
): PoolUsageSummaryResult =>
  isAhead
    ? summary
    : {
        ...summary,
        forecasts: { ...summary.forecasts, series: [], warnings: [] },
      };

const readSummary = (
  summary: SummaryState["summary"] | undefined,
  isAhead: boolean
): SummaryState["summary"] | undefined =>
  summary?.ok === true
    ? { ok: true, value: upToEnd(summary.value, isAhead) }
    : summary;

/** The time the figures cover, in words. */
const periodOf = (
  { from, timezone, to }: PoolUsageSummaryResult,
  isSince: boolean,
  ended: HistoryEnd | undefined
) => {
  const until =
    ended === undefined ? "" : ` up to ${formatDayMonth(to, timezone)}`;
  return isSince
    ? `since ${formatDayMonth(from, timezone)}${until}`
    : `${ended === undefined ? "last " : ""}${calendarDays(from, to, timezone).length} days${until}`;
};

/** The range and metric choices, and what is wrong with the recorded requests right now. */
const UsageHead = ({
  bounds,
  controls,
  ended,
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
  ended: HistoryEnd | undefined;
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
          : sinceOption(
              summary.retainedFirstAt,
              untilWhen(now, ended?.at),
              summary.timezone
            )
      }
      bounds={bounds}
      ended={ended}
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

const Attribution = ({ state }: { state: SummaryState | undefined }) => {
  if (state?.status.ok !== true) {
    return null;
  }
  const { unattributedChatGPTSince, timezone } = state.status.value;
  return unattributedChatGPTSince === undefined ? null : (
    <p className="pool-caption">
      Since {formatDay(unattributedChatGPTSince, timezone)}, the gateway counts
      ChatGPT requests over WebSocket without knowing which account served them.
    </p>
  );
};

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
  const ended = endOf(state);
  const isAhead = canLookAhead(ended, now);
  const summary = notSetUp ? undefined : readSummary(state?.summary, isAhead);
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
          ended={ended}
          noHistory={noHistory}
          now={now}
          onHistory={onHistory}
          readAgo={readAgo}
          showIncidents={showIncidents}
          summary={availableSummary(summary)}
          updating={updating}
        />
      )}
      <Attribution state={state} />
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
            period={periodOf(
              summary.value,
              controls.range.kind === "since",
              ended
            )}
          />
          <SummaryChart
            hasHistory={!noHistory}
            isAhead={isAhead}
            summary={summary.value}
            by={shownBy}
            metric={controls.metric}
            name={name}
          />
          <SummaryBreakdown
            hasEnded={ended !== undefined}
            summary={summary.value}
            by={shownBy}
            now={now}
            metric={controls.metric}
            view={view}
            name={name}
          />
          {isAhead && (
            <SummaryForecasts
              summary={summary.value}
              metric={controls.metric}
              name={name}
              hasHistory={!noHistory}
              error={state?.forecastError}
              lab={(provider) => labIdentity(providers, provider)}
            />
          )}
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
