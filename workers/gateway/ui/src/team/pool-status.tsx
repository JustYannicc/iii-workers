import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import type { teamPool } from "../../../src/team/panels-contract.ts";
import { Freshness } from "../freshness.tsx";
import type { Panel } from "./fresh-read.ts";
import { pool } from "./panels-state.ts";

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

export const PoolStatusLine = ({
  panel,
  onRetry,
}: {
  panel: Panel<Status>;
  onRetry: () => void;
}) => {
  if (panel.kind === "unavailable" || panel.kind === "reading") {
    return null;
  }
  const status = panel.kind === "shown" ? words(panel.value) : undefined;
  return (
    <Freshness
      status={status}
      failed={status === undefined}
      error="Pool status unavailable"
      now={0}
      observedAt={null}
      updating={false}
      onRetry={onRetry}
    />
  );
};

export const PoolStatus = () => {
  const panel = useAtomValue(pool.panel);
  const retry = useAtomSet(pool.retry);
  return (
    <PoolStatusLine
      panel={panel}
      onRetry={() => {
        retry(undefined);
      }}
    />
  );
};
