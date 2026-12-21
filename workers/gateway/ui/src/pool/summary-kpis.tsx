import type { ReactNode } from "react";

import type { PoolUsageSummaryResult } from "./pool-types.ts";
import {
  formatCount,
  formatDelta,
  formatShare,
  formatShort,
  metricLabel,
  plural,
} from "./summary-format.ts";
import { comparisonDelta } from "./summary-insights.ts";
import {
  busiestWeekday,
  cacheShare,
  calendarDays,
  dayTotal,
  knownRuns,
  stack,
  total,
} from "./summary-model.ts";
import type { Metric } from "./summary-model.ts";
/** Known days only: an unknown day breaks the line, it never dips to zero. */
const Spark = function Spark({
  values,
}: {
  values: readonly (number | null)[];
}) {
  const runs = knownRuns(values);
  const max = Math.max(0, ...runs.flat().map((point) => point.value));
  if (values.length < 2 || max === 0 || runs.every((run) => run.length < 2)) {
    return <div className="pool-spark-empty" aria-hidden="true" />;
  }
  const x = (index: number) => (index / (values.length - 1)) * 100;
  return (
    // lint-allow no-inline-svg — data marks are drawn in this SVG.
    <svg
      viewBox="0 0 100 24"
      preserveAspectRatio="none"
      className="pool-spark"
      aria-hidden="true"
    >
      {runs
        .filter((run) => run.length > 1)
        .map(([first, ...tail]) =>
          first === undefined ? null : (
            <polyline
              key={first.index}
              points={[first, ...tail]
                .map(
                  (point) =>
                    `${x(point.index)},${24 - (point.value / max) * 22}`
                )
                .join(" ")}
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              vectorEffect="non-scaling-stroke"
            />
          )
        )}
    </svg>
  );
};

export const Kpi = function Kpi(props: {
  /** The tile's accessible name; the visible label can be shorter. */
  name: string;
  label: string;
  period: string;
  value: string;
  line: ReactNode;
  /** A sparkline, or the share a thin bar shows instead. */
  spark?: readonly (number | null)[];
  bar?: number;
}) {
  return (
    <section aria-label={props.name} className="pool-kpi-tile">
      <span className="pool-kpi-label">
        <span>{props.label}</span>
        <span>{props.period}</span>
      </span>
      <span className="pool-kpi-amount">{props.value}</span>
      <span className="pool-caption-pretty">{props.line}</span>
      {props.bar === undefined ? (
        <span className="pool-kpi-footnote-dim">
          <Spark values={props.spark ?? []} />
        </span>
      ) : (
        <span aria-hidden="true" className="pool-kpi-cache">
          <span
            className="pool-kpi-cache-value"
            style={{ width: `${Math.round(props.bar * 100)}%` }}
          />
        </span>
      )}
    </section>
  );
};

/** "+547% vs the 90 days before", coloured like the approved mock: up in amber, down in green. */
const Change = function Change({
  current,
  value,
  days,
  note,
  complete,
}: {
  complete: boolean;
  /** This range's total; when it is unknown the line says so instead of blaming the days before. */
  current: number | null;
  value: number | null;
  days: number;
  note?: string;
}) {
  const change = formatDelta(value);
  const movement = value ?? 0;
  let tone = "";
  if (movement > 0.005) {
    tone = "pool-incident-icon";
  } else if (movement < -0.005) {
    tone = "pool-kpi-improvement";
  }
  let empty = "history is incomplete for this comparison";
  if (complete) {
    empty =
      current === null
        ? "no total to compare"
        : `nothing in the ${days} days before to compare`;
  }
  return (
    <>
      {change === null ? (
        empty
      ) : (
        <>
          <span className={tone}>{change}</span> vs the {days} days before
        </>
      )}
      {note === undefined ? "" : ` · ${note}`}
    </>
  );
};

const atLeast = (part: { missing: number; value: number | null }) =>
  part.missing > 0 && part.value !== null ? "≥ " : "";

export const Kpis = function Kpis({
  summary,
  metric,
  period,
}: {
  summary: PoolUsageSummaryResult;
  metric: Metric;
  /** "last 90 days", or "since 5 May" for the since-start range, as By lab names it. */
  period: string;
}) {
  // The selected calendar, not just the days that had usage, so a quiet week averages honestly.
  const calendar = {
    from: summary.from,
    to: summary.to,
    knownDays: summary.historyCoverage.knownDays,
  };
  const days = (m: Metric) =>
    stack(summary.daily, "provider", m, calendar).days.map(dayTotal);
  const cost = total(summary.daily, "cost");
  const requests = total(summary.daily, "requests");
  const tokens = total(summary.daily, "tokens");
  const complete = summary.comparisonComplete === true;
  const share = cacheShare(summary.daily);
  const dayCount = Math.max(
    1,
    calendarDays(summary.from, summary.to, summary.timezone).length
  );
  const chosen = total(summary.daily, metric);
  const selected = chosen.value;
  // The line names requests, so the busiest day is by requests, over whole days only.
  const busiest = busiestWeekday(
    stack(summary.daily, "provider", "requests", calendar).days.filter(
      (day) => !day.partial
    )
  );
  return (
    <div className="pool-kpi-grid">
      <Kpi
        name="Est. cost"
        label="Est. cost"
        period={period}
        value={`${atLeast(cost)}${formatShort("cost", cost.value)}`}
        line={
          <Change
            current={cost.value}
            value={comparisonDelta(summary, "cost")}
            complete={complete}
            days={dayCount}
            note={
              cost.missing > 0
                ? `${formatCount(cost.missing)} unpriced`
                : undefined
            }
          />
        }
        spark={days("cost")}
      />
      <Kpi
        name="Requests"
        label="Requests"
        period={period}
        value={formatShort("requests", requests.value)}
        line={
          <Change
            current={requests.value}
            value={comparisonDelta(summary, "requests")}
            complete={complete}
            days={dayCount}
          />
        }
        spark={days("requests")}
      />
      <Kpi
        name="Tokens"
        label="Tokens"
        period={period}
        value={`${atLeast(tokens)}${formatShort("tokens", tokens.value)}`}
        line={[
          share.share === null
            ? null
            : `${formatShare(share.share)} cache reads${share.partial ? " of fully counted days" : ""}`,
          share.share === null
            ? null
            : `${formatShort("tokens", share.fresh)} fresh in + out`,
          tokens.missing > 0
            ? `known for all but ${plural(tokens.missing, "request", "requests")}`
            : null,
        ]
          .filter(Boolean)
          .join(" · ")}
        {...(share.share === null
          ? { spark: days("tokens") }
          : { bar: share.share })}
      />
      <Kpi
        name={`${metricLabel[metric]} per day`}
        label="Per day"
        period="average"
        value={`${atLeast(chosen)}${formatShort(metric, selected === null ? null : selected / dayCount)}`}
        line={[
          requests.value === null
            ? null
            : `${formatShort("requests", requests.value / dayCount)} requests`,
          busiest === null ? null : `busiest ${busiest}`,
        ]
          .filter(Boolean)
          .join(" · ")}
        spark={days(metric)}
      />
    </div>
  );
};
