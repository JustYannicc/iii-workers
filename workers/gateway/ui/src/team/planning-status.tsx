import { planningText } from "health-contract/planning-status";
import type { PlanningReport } from "health-contract/planning-status";
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import { Again } from "./again.tsx";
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
  if (panel.kind === "failed") {
    return (
      <p className="pool-caption-pretty" data-gateway-team="planning">
        Couldn’t check planning time. Check Watch’s health file.{" "}
        <Again onClick={onRetry} />
      </p>
    );
  }
  const text = planningText(panel.value);
  return text === undefined ? null : (
    <output className="pool-incident" data-gateway-team="planning">
      {text}
    </output>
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
