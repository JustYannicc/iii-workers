import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import type { teamTools } from "../../../src/team/panels-contract.ts";
import { formatCount } from "../pool/summary-format.ts";
import { Again } from "./again.tsx";
import type { Panel } from "./fresh-read.ts";
import { tools, toolsAgain } from "./panels-state.ts";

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

const Weeks = ({ clients, weeks }: Report) => (
  <>
    {weeks.every((row) => row.count === null) ? (
      <output className="pool-caption">
        No weekly tool counts released for these weeks. New ones can come on
        Tuesdays.
      </output>
    ) : (
      weeks.map((row) => <Week key={row.week} row={row} />)
    )}
    <details className="pool-caption-pretty">
      <summary>Which calls count?</summary>
      Weeks run Monday through Sunday in UTC. Counts appear no earlier than the
      next Tuesday at 00:00 UTC. Only released actions count. Reported failures
      may be incomplete. {clients.join(" · ")}
    </details>
  </>
);

export const ToolsSummary = ({
  panel,
  again = false,
  onRetry,
}: {
  panel: Panel<Report>;
  /** It is reading another time, so its heading stays. */
  again?: boolean;
  onRetry: () => void;
}) => {
  if (panel.kind === "unavailable" || (panel.kind === "reading" && !again)) {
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
        {panel.kind === "failed" && <Again onClick={onRetry} />}
        {panel.kind === "reading" && (
          <span className="pool-caption">Reading…</span>
        )}
      </div>
      {panel.kind === "failed" && (
        <div role="alert">Weekly tool usage unavailable.</div>
      )}
      {panel.kind === "shown" && <Weeks {...panel.value} />}
    </section>
  );
};

export const ToolsPanel = () => {
  const panel = useAtomValue(tools.panel);
  const again = useAtomValue(toolsAgain);
  const retry = useAtomSet(tools.retry);
  return (
    <ToolsSummary
      again={again}
      panel={panel}
      onRetry={() => {
        retry(undefined);
      }}
    />
  );
};
