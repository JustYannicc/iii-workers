import { useAtomValue } from "iii-effect-ui/react";

import { Button } from "../pool/controls.tsx";
import { sessionState } from "./access.ts";

export const OperatorPage = () => {
  const { phase, start, check, logout } = useAtomValue(sessionState);
  return (
    <section className="gateway-ui-section" aria-label="Account pools">
      <div className="gateway-ui-section-head">
        <h2>Account pools</h2>
        {phase.kind === "active" && (
          <Button variant="outline" onClick={logout}>
            Sign out
          </Button>
        )}
      </div>
      {phase.kind === "checking" && <output>Checking access…</output>}
      {phase.kind === "signed-out" && (
        <div>
          <p>
            Sign in with an administrator account to inspect shared capacity and
            manage models.
          </p>
          <Button onClick={start}>Sign in</Button>
        </div>
      )}
      {phase.kind === "challenge" && (
        <div>
          <p>
            Enter <strong>{phase.challenge.userCode}</strong> on the
            verification page. Keep this tab open.
          </p>
          <a
            href={phase.challenge.verificationUri}
            target="_blank"
            rel="noreferrer"
          >
            Open verification page
          </a>
          <Button variant="ghost" onClick={logout}>
            Cancel
          </Button>
        </div>
      )}
      {phase.kind === "active" && !phase.session.admin && (
        <p role="alert">
          Administrator access is required. Sign out to use another account.
        </p>
      )}
      {phase.kind === "active" && phase.session.admin && (
        <p>Signed in as an administrator.</p>
      )}
      {phase.kind === "unavailable" && (
        <div role="alert">
          Couldn’t verify access. <Button onClick={check}>Try again</Button>
        </div>
      )}
      {phase.kind === "logout-failed" && (
        <div role="alert">
          Couldn’t confirm sign-out.{" "}
          <Button onClick={logout}>Retry sign-out</Button>
        </div>
      )}
    </section>
  );
};
