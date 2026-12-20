// A managed team pool's Health panel: per provider its availability level, account counts, next
// reset and, where published, the exact figures with their age; incidents without times. Drawn
// only from a fresh read: nothing stays on screen once a read fails, and a gateway not configured
// for a team pool draws nothing at all.
import { useAtomSet, useAtomValue } from "iii-effect-ui/react";

import type { StatusView } from "../../../src/team/panels-contract.ts";
import { InlineError, ToneChip } from "../bits.tsx";
import { Button } from "../pool/controls.tsx";
import { incidentText, providerLines } from "./health-words.ts";
import { health } from "./panels-state.ts";

const Providers = ({ view }: { view: StatusView }) => (
  <ul className="gateway-ui-account-list">
    {view.providers.map((provider) => {
      const lines = providerLines(provider);
      return (
        <li className="gateway-ui-account" key={provider.provider}>
          <div className="gateway-ui-account-head">
            <span className="gateway-ui-account-name">{lines.name}</span>
            <ToneChip tone={lines.level.tone}>{lines.level.label}</ToneChip>
          </div>
          <dl>
            <dt>Accounts</dt>
            <dd>{lines.accounts}</dd>
            <dt>Next reset</dt>
            <dd>{lines.nextReset}</dd>
            <dt>Deficit</dt>
            <dd>{lines.deficit}</dd>
            <dt>Runs out</dt>
            <dd>{lines.exhaustion}</dd>
            {lines.asOf !== null && (
              <>
                <dt>Exact figures</dt>
                <dd>{lines.asOf}</dd>
              </>
            )}
          </dl>
        </li>
      );
    })}
  </ul>
);

const Incidents = ({ view }: { view: StatusView }) =>
  view.incidents.length === 0 ? (
    <p>No incidents.</p>
  ) : (
    <ul className="gateway-ui-account-list" aria-label="Incidents">
      {view.incidents.map((incident) => (
        <li
          className="gateway-ui-account"
          key={`${incident.kind}:${incident.provider}`}
        >
          <ToneChip tone={incident.severity === "critical" ? "warn" : "muted"}>
            {incident.severity === "critical" ? "Critical" : "Warning"}
          </ToneChip>{" "}
          {incidentText(incident)}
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
  return (
    <section
      aria-label="Team pool health"
      className="gateway-ui-section"
      data-gateway-team="health"
    >
      <div className="gateway-ui-section-head">
        <h2>Health</h2>
      </div>
      {panel.kind === "failed" ? (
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
      ) : (
        <>
          <Providers view={panel.value} />
          <h3>Incidents</h3>
          <Incidents view={panel.value} />
        </>
      )}
    </section>
  );
};
