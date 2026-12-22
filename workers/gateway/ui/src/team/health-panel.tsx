// A managed team pool's Health panel: per provider its availability level, account counts and
// next reset; incidents without times. No capacity figure is drawn. Drawn only from a fresh read:
// nothing stays on screen once a read fails, and a gateway not configured for a team pool draws
// nothing at all.
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import { InlineError, ToneChip } from "../bits.tsx";
import { Button } from "../pool/controls.tsx";
import { healthModel } from "./health-words.ts";
import type { HealthModel } from "./health-words.ts";
import { health } from "./panels-state.ts";

const Providers = ({ model }: { model: HealthModel }) => (
  <ul className="gateway-ui-account-list">
    {model.providers.map((lines) => (
      <li className="gateway-ui-account" key={lines.key}>
        <div className="gateway-ui-account-head">
          <span className="gateway-ui-account-name">{lines.name}</span>
          <ToneChip tone={lines.level.tone}>{lines.level.label}</ToneChip>
        </div>
        {lines.level.detail !== undefined && <p>{lines.level.detail}</p>}
        <dl>
          <dt>Accounts</dt>
          <dd>{lines.accounts}</dd>
          {lines.nextReset === null ? null : (
            <>
              <dt>Next reset</dt>
              <dd>{lines.nextReset}</dd>
            </>
          )}
        </dl>
      </li>
    ))}
  </ul>
);

const Incidents = ({ model }: { model: HealthModel }) =>
  model.incidents.length === 0 ? (
    <p>No incidents.</p>
  ) : (
    <ul className="gateway-ui-account-list" aria-label="Incidents">
      {model.incidents.map((incident) => (
        <li className="gateway-ui-account" key={incident.key}>
          <ToneChip tone={incident.severity.tone}>
            {incident.severity.label}
          </ToneChip>{" "}
          {incident.text}
        </li>
      ))}
    </ul>
  );

export const HealthPanel = () => {
  const panel = useAtomValue(health.panel);
  const retry = useAtomSet(health.retry);
  if (panel.kind === "unavailable" || panel.kind === "reading") {
    return null;
  }
  if (panel.kind === "failed") {
    return (
      <section
        aria-label="Team pool health"
        className="gateway-ui-section"
        data-gateway-team="health"
      >
        <div className="gateway-ui-section-head">
          <h2>Health</h2>
        </div>
        <div role="alert">
          <InlineError
            message={
              panel.timedOut
                ? "The pool's health took too long to read."
                : "Couldn't read the pool's health."
            }
          />
          <Button
            onClick={() => {
              retry(undefined);
            }}
            variant="outline"
          >
            Try again
          </Button>
        </div>
      </section>
    );
  }
  const model = healthModel(panel.value);
  return (
    <section
      aria-label="Team pool health"
      className="gateway-ui-section"
      data-gateway-team="health"
    >
      <div className="gateway-ui-section-head">
        <h2>Health</h2>
      </div>
      {model.providers.length === 0 ? (
        <p>No current reading of the pool.</p>
      ) : (
        <Providers model={model} />
      )}
      <h3>Incidents</h3>
      <Incidents model={model} />
    </section>
  );
};
