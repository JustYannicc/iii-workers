// A managed team pool's Health panel: per provider its availability level, account counts and
// next reset; incidents without times. No capacity figure is drawn. Drawn only from a fresh read:
// nothing stays on screen once a read fails, and a gateway not configured for a team pool draws
// nothing at all.
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import { InlineError } from "../bits.tsx";
import { StatusChip } from "../pool/status-chip.tsx";
import { Again } from "./again.tsx";
import { healthModel } from "./health-words.ts";
import type { HealthModel } from "./health-words.ts";
import { health, healthAgain } from "./panels-state.ts";

const chip = { muted: "unknown", ok: "ok", warn: "warn" } as const;

const Providers = ({ model }: { model: HealthModel }) => (
  <ul className="gateway-ui-account-list">
    {model.providers.map((lines) => (
      <li className="gateway-ui-account" key={lines.key}>
        <div className="gateway-ui-account-head">
          <span className="gateway-ui-team-provider">
            <span className="gateway-ui-account-name">{lines.name}</span>
            <span className="pool-caption">{lines.line}</span>
          </span>
          <StatusChip tone={chip[lines.level.tone]}>
            {lines.level.label}
          </StatusChip>
        </div>
        {lines.level.detail !== undefined && (
          <p className="pool-caption-pretty">{lines.level.detail}</p>
        )}
      </li>
    ))}
  </ul>
);

const Incidents = ({ model }: { model: HealthModel }) =>
  model.incidents.length > 0 && (
    <ul className="gateway-ui-account-list" aria-label="Incidents">
      {model.incidents.map((incident) => (
        <li className="gateway-ui-account" key={incident.key}>
          <div className="gateway-ui-account-head">
            <span>{incident.text}</span>
            <StatusChip tone={chip[incident.severity.tone]}>
              {incident.severity.label}
            </StatusChip>
          </div>
        </li>
      ))}
    </ul>
  );

const Shown = ({ model }: { model: HealthModel }) => (
  <>
    {model.providers.length === 0 ? (
      <p>No current reading of the pool.</p>
    ) : (
      <Providers model={model} />
    )}
    <Incidents model={model} />
  </>
);

export const HealthPanel = () => {
  const panel = useAtomValue(health.panel);
  const again = useAtomValue(healthAgain);
  const retry = useAtomSet(health.retry);
  if (panel.kind === "unavailable" || (panel.kind === "reading" && !again)) {
    return null;
  }
  const model = panel.kind === "shown" ? healthModel(panel.value) : null;
  return (
    <section
      aria-label="Team pool health"
      className="gateway-ui-section"
      data-gateway-team="health"
    >
      <div className="gateway-ui-section-head">
        <h2>Health</h2>
        {panel.kind === "failed" && (
          <Again
            onClick={() => {
              retry(undefined);
            }}
          />
        )}
        {panel.kind === "reading" && (
          <span className="pool-caption">Reading…</span>
        )}
        {model?.incidents.length === 0 && (
          <span className="pool-caption">No incidents</span>
        )}
      </div>
      {panel.kind === "failed" && (
        <div role="alert">
          <InlineError
            message={
              panel.timedOut
                ? "The pool's health took too long to read."
                : "Couldn't read the pool's health."
            }
          />
        </div>
      )}
      {model !== null && <Shown model={model} />}
    </section>
  );
};
