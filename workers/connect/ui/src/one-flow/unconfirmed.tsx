// The accounts a service's own worker signed in from the person's own browser that wait for their
// yes: on the row for as long as there is no answer, also after a reload. Nobody uses one before.
import { useAtomSet } from "iii-effect-ui/react";
import { useState } from "react";

import { confirmAtSteps } from "../own-sign-in.ts";
import type { StepRow } from "../steps.ts";
import { WhoseStep } from "./own-browser.tsx";

type Waiting = NonNullable<StepRow["unconfirmed"]>[number];

const Asked = ({
  locked,
  row: { id, name: service },
  waiting: { account, name, sign_in: signIn },
}: {
  /** The list is from before this visit: what it asks may be answered already. */
  readonly locked: boolean;
  readonly row: StepRow;
  readonly waiting: Waiting;
}) => {
  const confirm = useAtomSet(confirmAtSteps, { mode: "promise" });
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  const answer = async (yes: boolean) => {
    setBusy(true);
    const end = await confirm({ account, service: id, sign_in: signIn, yes });
    setSaid(end.said);
    setBusy(false);
  };
  return (
    <div className="rounded-xl border p-3">
      <WhoseStep
        busy={busy || locked}
        noAlso={`If you say no, that account is also signed out of ${service} in the browser it came from.`}
        onNo={() => {
          void answer(false);
        }}
        onYes={() => {
          void answer(true);
        }}
        said={said}
        service={{ name: service }}
        whose={name === "" ? { before: "new" } : { before: "new", name }}
      />
    </div>
  );
};

export const Unconfirmed = ({
  locked,
  row,
}: {
  readonly locked: boolean;
  readonly row: StepRow;
}) =>
  row.unconfirmed?.map((waiting) => (
    <Asked key={waiting.sign_in} locked={locked} row={row} waiting={waiting} />
  ));
