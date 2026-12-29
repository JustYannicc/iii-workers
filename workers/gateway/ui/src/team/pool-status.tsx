import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import type { teamPool } from "../../../src/team/panels-contract.ts";
import { Again } from "./again.tsx";
import type { Panel } from "./fresh-read.ts";
import { pool, poolAgain } from "./panels-state.ts";
import { refreshPage } from "./refresh.ts";

type Status = typeof teamPool.output.Type;

const reasons: Record<NonNullable<Status["reason"]>, string> = {
  access_unavailable: "Can’t check access",
  busy: "Too many requests at once",
  draining: "Shutting down",
  ledger_unavailable: "Can’t record usage",
  starting: "Starting up or waiting for a connection",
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

export const PoolStatus = () => {
  const panel = useAtomValue(pool.panel);
  const again = useAtomValue(poolAgain);
  const refresh = useAtomSet(refreshPage);
  if (panel.kind === "unavailable" || (panel.kind === "reading" && !again)) {
    return null;
  }
  return (
    <div className="gateway-ui-team-line">
      <PoolStatusLine panel={panel} />
      <Again
        onClick={() => {
          refresh(undefined);
        }}
      >
        Refresh
      </Again>
    </div>
  );
};
