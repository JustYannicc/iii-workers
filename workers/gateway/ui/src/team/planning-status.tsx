import { planningText } from "health-contract/planning-status";
import type { PlanningReport } from "health-contract/planning-status";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import { Button } from "../pool/controls.tsx";
import type { Panel } from "./fresh-read.ts";
import { planning } from "./planning-state.ts";

export const PlanningSummary = ({
  panel,
  onRetry,
}: {
  panel: Panel<PlanningReport>;
  onRetry: () => void;
}) => {
  if (panel.kind === "unavailable" || panel.kind === "reading") {
    return null;
  }
  const text =
    panel.kind === "shown"
      ? planningText(panel.value)
      : "Couldn’t check planning time. Check Watch’s health file.";
  if (text === undefined) {
    return null;
  }
  return (
    <section
      aria-label="Planning on this machine"
      className="gateway-ui-section"
      data-gateway-team="planning"
    >
      <div className="gateway-ui-section-head">
        <h2>Planning on this machine</h2>
        <Button variant="outline" onClick={onRetry}>
          {panel.kind === "failed" ? "Try again" : "Refresh"}
        </Button>
      </div>
      <output>{text}</output>
    </section>
  );
};

export const PlanningPanel = () => {
  const panel = useAtomValue(planning.panel);
  const retry = useAtomSet(planning.retry);
  return (
    <PlanningSummary
      panel={panel}
      onRetry={() => {
        retry(undefined);
      }}
    />
  );
};
