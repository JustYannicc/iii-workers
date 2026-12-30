import { uiClasses } from "@iii-dev/console-ui";
import { useAtom, useAtomValue } from "iii-effect-ui/react";

import { accountUsage, openLabs, rangeInput } from "../state.ts";
import { Button } from "./controls.tsx";
import { labIdentity } from "./lab-name.ts";
import { LabMark, labColor } from "./lab.tsx";
import type { PoolView, PoolUsageSummaryResult } from "./pool-types.ts";
import { Drilldown } from "./summary-accounts.tsx";
import { resultOf } from "./summary-data.ts";
import { plural, formatShort } from "./summary-format.ts";
import { knownRuns } from "./summary-model.ts";
import type { Breakdown, Metric, Total } from "./summary-model.ts";
import { summaryLabExplanation } from "./summary-names.ts";
import {
  formatTableShare,
  partialTotalsNote,
  rangeText,
  summaryTable,
  unnamedLabNote,
} from "./summary-table.ts";
import type { TableRow } from "./summary-table.ts";

/** The mock's 96×20 line over the window's days; an unknown day breaks it instead of dipping. */
const Sparkline = function Sparkline({
  values,
  color,
}: {
  values: readonly (number | null)[];
  color: string;
}) {
  const runs = knownRuns(values).filter((run) => run.length > 1);
  const max = Math.max(0, ...runs.flat().map((point) => point.value));
  if (values.length < 2 || max === 0 || runs.length === 0) {
    return <span aria-hidden="true" className="pool-spark-placeholder" />;
  }
  const x = (index: number) => (index / (values.length - 1)) * 96;
  return (
    // lint-allow no-inline-svg — data marks are drawn in this SVG.
    <svg aria-hidden="true" width="96" height="20" className="pool-block">
      {runs.map((run) => (
        <polyline
          key={run[0]?.index}
          points={run
            .map(
              (point) =>
                `${x(point.index).toFixed(1)},${(19 - (point.value / max) * 17).toFixed(1)}`
            )
            .join(" ")}
          fill="none"
          stroke={color}
          strokeWidth="1.3"
        />
      ))}
    </svg>
  );
};

const Share = function Share({
  share,
  color,
}: {
  share: number | null;
  color: string;
}) {
  if (share === null) {
    return <span className="pool-quiet">—</span>;
  }
  return (
    <span className="pool-share-figure">
      <span className="pool-tabular">{formatTableShare(share)}</span>
      <span aria-hidden="true" className="pool-share-track">
        <span
          className="pool-share-fill"
          style={{ width: `${(share * 100).toFixed(1)}%`, background: color }}
        />
      </span>
    </span>
  );
};

const cell = "pool-breakdown-cell";
const head = "pool-breakdown-header";
// The mock hides these columns on a phone (its `hide-m`).
const wide = "pool-desktop-only";

/** A known sum never reads as the whole when some requests lack the metric: "≥ $3.1k". */
const short = (metric: Metric, total: Total) =>
  `${total.missing > 0 && total.value !== null ? "≥ " : ""}${formatShort(metric, total.value)}`;

const Figures = function Figures({
  row,
  color,
}: {
  row: TableRow;
  color: string;
}) {
  return (
    <>
      <td className={`${cell} ${wide}`}>
        <Sparkline values={row.spark} color={color} />
      </td>
      <td className={`${cell} pool-number`}>
        {formatShort("requests", row.requests)}
      </td>
      <td className={`${cell} ${wide} pool-number`}>
        {short("tokens", row.tokens)}
      </td>
      <td className={`${cell} pool-number`}>{short("cost", row.cost)}</td>
      <td className={`${cell} ${wide} pool-align-right`}>
        <Share share={row.share} color={color} />
      </td>
    </>
  );
};

const shareOf: Record<Metric, string> = {
  cost: "Share of est. cost",
  tokens: "Share of tokens",
  requests: "Share of requests",
};

const accountsInPoolText = function accountsInPoolText(
  view: PoolView,
  lab: string
) {
  const count = view.accounts.filter((account) => account.kind === lab).length;
  return count === 0
    ? "No account in pool"
    : plural(count, "account in pool", "accounts in pool");
};

export const SummaryBreakdown = function SummaryBreakdown({
  summary,
  by,
  metric,
  view,
  name,
  now,
  hasEnded,
}: {
  now: number;
  /** The history is no longer fetched, so its ranges end on a day and not today. */
  hasEnded: boolean;
  summary: PoolUsageSummaryResult;
  by: Breakdown;
  metric: Metric;
  view: PoolView | undefined;
  name: (provider: string | null) => string;
}) {
  const groups =
    by === "model" ? (summary.models?.groups ?? []) : summary.daily;
  const table = summaryTable(
    groups,
    by,
    metric,
    {
      timezone: summary.timezone,
      from: summary.from,
      to: summary.to,
      knownDays: summary.historyCoverage.knownDays,
    },
    hasEnded
  );
  const unnamed =
    table.unnamed === null
      ? null
      : unnamedLabNote(table.unnamed, metric, summaryLabExplanation(groups));
  const partial = partialTotalsNote(table.rows);
  const [open, setOpen] = useAtom(openLabs);
  const toggle = (lab: string) => {
    const next = new Set(open);
    if (next.has(lab)) {
      next.delete(lab);
    } else {
      next.add(lab);
    }
    setOpen(next);
  };
  const modelLab = (model: string | null) =>
    groups.find((group) => (group.model ?? null) === model)?.provider ?? null;
  const notes = [unnamed, partial].filter((note) => note !== null);
  let message: string | null =
    table.rows.length === 0 && notes.length === 0
      ? "No usage in this range."
      : null;
  if (by === "model" && summary.models?.status !== "available") {
    message =
      summary.models?.reason ?? "Models aren't available for this range.";
  }
  return (
    <section
      aria-labelledby="usage-breakdown-heading"
      className="pool-summary-section"
    >
      <div className="pool-section-heading">
        <h2 id="usage-breakdown-heading" className="pool-section-title">
          {by === "model" ? "By model" : "By lab"}
        </h2>
        <span className="pool-caption">
          {rangeText(
            summary.from,
            summary.to,
            summary.timezone,
            undefined,
            hasEnded
          )}
        </span>
      </div>
      {message === null ? (
        <div className="pool-breakdown-card">
          {table.rows.length > 0 && (
            <table className="pool-breakdown-table">
              <thead>
                <tr className="pool-rule-below">
                  <th className={head}>{by === "model" ? "Model" : "Lab"}</th>
                  <th className={`${head} ${wide}`}>{table.sparkLabel}</th>
                  <th className={`${head} pool-align-right`}>Requests</th>
                  <th className={`${head} ${wide} pool-align-right`}>Tokens</th>
                  <th className={`${head} pool-align-right`}>Est. cost</th>
                  <th className={`${head} ${wide} pool-align-right`}>
                    {shareOf[metric]}
                  </th>
                </tr>
              </thead>
              {table.rows.map((row) => {
                const lab = by === "provider" ? row.key : null;
                const color = labColor(
                  by === "provider" ? row.key : modelLab(row.key)
                );
                const expanded = lab !== null && open.has(lab);
                const inPool =
                  lab === null || view === undefined
                    ? null
                    : accountsInPoolText(view, lab);
                return (
                  <tbody
                    key={row.key ?? "none"}
                    className="pool-breakdown-lab-group"
                  >
                    <tr>
                      <td className={cell}>
                        {lab === null ? (
                          <div className="pool-breakdown-name">
                            <span
                              aria-hidden="true"
                              className="pool-model-swatch"
                              style={{ background: color }}
                            />
                            <div className="pool-lab-name-stack">
                              <span className="pool-model-name">
                                {row.key ?? "Unknown model"}
                              </span>
                              <span className="pool-caption">
                                {name(modelLab(row.key))}
                              </span>
                            </div>
                          </div>
                        ) : (
                          <div className="pool-breakdown-name">
                            <LabMark
                              provider={lab}
                              identity={labIdentity(view?.providers, lab)}
                            />
                            <div className="pool-lab-name-stack">
                              <span className="pool-breakdown-title">
                                {name(lab)}
                              </span>
                              {inPool === null ? (
                                // Until the pool view arrives the count is unknown, never "none".
                                <span
                                  aria-hidden="true"
                                  className={`pool-breakdown-count-loading ${uiClasses.pulse}`}
                                />
                              ) : (
                                <span className="pool-caption">{inPool}</span>
                              )}
                            </div>
                            <Button
                              size="xs"
                              variant="link"
                              className="pool-drill-link"
                              aria-expanded={expanded}
                              aria-controls={`accounts-${lab}`}
                              onClick={() => {
                                toggle(lab);
                              }}
                            >
                              Accounts {expanded ? "▾" : "▸"}
                            </Button>
                          </div>
                        )}
                      </td>
                      <Figures row={row} color={color} />
                    </tr>
                    {expanded && (
                      <tr>
                        <td colSpan={6} className="pool-no-padding">
                          <div
                            id={`accounts-${lab}`}
                            className="pool-drill-details"
                          >
                            <AccountsDrilldown
                              summary={summary}
                              lab={lab}
                              metric={metric}
                              view={view}

                              now={now}
                            />
                          </div>
                        </td>
                      </tr>
                    )}
                  </tbody>
                );
              })}
            </table>
          )}
          {notes.map((note) => (
            <p key={note} className="pool-breakdown-notes">
              {note}
            </p>
          ))}
        </div>
      ) : (
        <p className="pool-quiet-body">{message}</p>
      )}
    </section>
  );
};

const AccountsDrilldown = ({
  summary,
  ...props
}: Omit<Parameters<typeof Drilldown>[0], "read" | "onRetry"> & {
  summary: PoolUsageSummaryResult;
}) => {
  const { result, retry } = useAtomValue(accountUsage(rangeInput(summary)));
  const read = resultOf(useAtomValue(result));
  const [, setRetry] = useAtom(retry);
  return (
    <Drilldown
      {...props}
      read={read}
      onRetry={() => {
        setRetry((attempt) => attempt + 1);
      }}
    />
  );
};
