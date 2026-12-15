// Every installed worker and what it needs to be connected, below the services: so nothing
// installed is missing from the page, whether it signs in through connect, by hand, or with a key.
import { Card } from "@iii-dev/console-ui";
import { useId } from "react";

import type { Installed } from "./installed.ts";

export const InstalledView = ({ installed }: { installed: Installed }) => {
  const heading = useId();
  return (
    <section aria-labelledby={heading} className="connect-ui-suite">
      <div className="connect-ui-suite-head">
        <h3 className="connect-ui-suite-name" id={heading}>
          Every installed worker
        </h3>
        <span className="connect-ui-quiet">
          {installed.nothing === 1
            ? "1 installed worker needs nothing to be connected."
            : `${installed.nothing} installed workers need nothing to be connected.`}
        </span>
      </div>
      {installed.needing.length > 0 && (
        <Card>
          <ul className="connect-ui-account-list">
            {installed.needing.map((row) => (
              <li className="connect-ui-account" key={row.worker}>
                <div className="connect-ui-account-head">
                  <span className="connect-ui-account-name">{row.worker}</span>
                </div>
                {row.needs.map((need) => (
                  <p className="connect-ui-quiet" key={need}>
                    {need}
                  </p>
                ))}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </section>
  );
};
