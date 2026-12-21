import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import type { teamTools } from "../../../src/team/panels-contract.ts";
import { formatCount } from "../pool/summary-format.ts";
import type { Panel } from "./fresh-read.ts";
import { tools } from "./panels-state.ts";

type Report = typeof teamTools.output.Type;
const shown = (value: number | null) =>
  value === null ? "Not released" : formatCount(value);

const Week = ({ row }: { row: Report["weeks"][number] }) => {
  const label = `Week of ${row.week} (UTC)`;
  if (row.count === null) {
    return <p className="pool-caption">{label} · No counts released</p>;
  }
  return (
    <details>
      <summary>
        <strong>{label}</strong> · Calls {shown(row.count)} · Recognized calls{" "}
        {shown(row.recognized)} · Reported failures {shown(row.failures)}
      </summary>
      <div className="pool-breakdown-card pool-choice-scroll">
        <table className="pool-breakdown-table" aria-label={label}>
          <thead>
            <tr className="pool-rule-below">
              <th className="pool-breakdown-header">Connector / Action</th>
              <th className="pool-breakdown-header pool-align-right">Calls</th>
              <th className="pool-breakdown-header pool-align-right">
                Reported failures
              </th>
            </tr>
          </thead>
          <tbody>
            {row.actions.map(({ connector, action, count, failures }) => (
              <tr key={`${connector}/${action}`}>
                <td className="pool-breakdown-cell">
                  {connector} / {action}
                </td>
                <td className="pool-breakdown-cell pool-number">
                  {shown(count)}
                </td>
                <td className="pool-breakdown-cell pool-number">
                  {shown(failures)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
};

export const ToolsSummary = ({
  panel,
  onRetry,
}: {
  panel: Panel<Report>;
  onRetry: () => void;
}) => {
  if (panel.kind === "unavailable" || panel.kind === "reading") {
    return null;
  }
  return (
    <section
      aria-label="Weekly tool usage"
      className="gateway-ui-section"
      data-gateway-team="tools"
    >
      <div className="gateway-ui-section-head">
        <h2>Weekly tool usage</h2>
        <button type="button" className="gateway-ui-link" onClick={onRetry}>
          {panel.kind === "failed" ? "Try again" : "Refresh"}
        </button>
      </div>
      {panel.kind === "failed" ? (
        <div role="alert">Weekly tool usage unavailable.</div>
      ) : (
        <>
          <p className="pool-caption-pretty">
            Weeks run Monday through Sunday in UTC. Counts appear no earlier
            than the next Tuesday at 00:00 UTC. Only released actions count.
            Reported failures may be incomplete.
          </p>
          <p className="pool-caption">{panel.value.clients.join(" · ")}</p>
          {panel.value.weeks.every((row) => row.count === null) && (
            <output>No weekly tool counts released for these weeks.</output>
          )}
          {panel.value.weeks.map((row) => (
            <Week key={row.week} row={row} />
          ))}
        </>
      )}
    </section>
  );
};

export const ToolsPanel = () => {
  const panel = useAtomValue(tools.panel);
  const retry = useAtomSet(tools.retry);
  return (
    <ToolsSummary
      panel={panel}
      onRetry={() => {
        retry(undefined);
      }}
    />
  );
};
