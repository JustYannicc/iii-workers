import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import type { teamPool } from "../../../src/team/panels-contract.ts";
import { Again } from "./again.tsx";
import type { Panel } from "./fresh-read.ts";
import { limitsRetry } from "./live-limit-state.ts";
import {
  claudeWeeks,
  gauges,
  health,
  pool,
  poolAgain,
  tools,
  usageRead,
} from "./panels-state.ts";
import { planning } from "./planning-state.ts";

type Status = typeof teamPool.output.Type;

const reasons: Record<NonNullable<Status["reason"]>, string> = {
  access_unavailable: "Can’t check access",
  draining: "Shutting down",
  ledger_unavailable: "Can’t record usage",
  starting: "Starting up",
  stopped: "Stopped",
};

const words = ({ ready, reason }: Status) => {
  if (ready) {
    // A reason says why the pool cannot serve. Never claim readiness on conflicting signals.
    return reason === undefined ? "Pool ready" : undefined;
  }
  return reason === undefined
    ? "Pool not ready"
    : `Pool not ready · ${reasons[reason]}`;
};

export const PoolStatusLine = ({ panel }: { panel: Panel<Status> }) => {
  if (panel.kind === "unavailable" || panel.kind === "reading") {
    return null;
  }
  const status = panel.kind === "shown" ? words(panel.value) : undefined;
  return (
    <p className="gateway-ui-freshness">
      {status === undefined ? (
        <span className="gateway-ui-freshness-failed">
          Pool status unavailable
        </span>
      ) : (
        <span>{status}</span>
      )}
    </p>
  );
};

// Reads every panel again but the forecast: it replays the same history as the dials, and the
// planner takes one replay at a time. A replay that is still running goes on.
const Refresh = () => {
  const replaying = useAtomValue(gauges.panel).kind === "reading";
  const replay = useAtomSet(gauges.retry);
  const reads = [
    useAtomSet(pool.retry),
    useAtomSet(limitsRetry),
    useAtomSet(health.retry),
    useAtomSet(claudeWeeks.retry),
    useAtomSet(useAtomValue(usageRead).retry),
    useAtomSet(tools.retry),
    useAtomSet(planning.retry),
  ];
  return (
    <Again
      onClick={() => {
        for (const read of replaying ? reads : [replay, ...reads]) {
          read(undefined);
        }
      }}
    >
      Refresh
    </Again>
  );
};

export const PoolStatus = () => {
  const panel = useAtomValue(pool.panel);
  const again = useAtomValue(poolAgain);
  if (panel.kind === "unavailable" || (panel.kind === "reading" && !again)) {
    return null;
  }
  return (
    <div className="gateway-ui-team-line">
      <PoolStatusLine panel={panel} />
      <Refresh />
    </div>
  );
};
