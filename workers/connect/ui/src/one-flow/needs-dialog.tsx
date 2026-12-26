// What a service needs from the person beside their sign-in, such as a password for one function: the
// same dialog whether a request was refused for want of it or the service cannot work without it.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import type { ReactNode } from "react";

import { OneInput } from "../account-inputs.tsx";
import type { Give } from "../actions.ts";
import { whyAsked } from "../asked-words.ts";
import { calledIn } from "../look.ts";
import { wantedNow } from "../suites.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import { Said } from "./app-form.tsx";
import { AccountName } from "./covered.tsx";

export const NeedsDialog = ({
  give,
  logo,
  onClose,
  problem,
  row,
  suite,
}: {
  readonly give: Give;
  readonly logo: ReactNode;
  readonly onClose: () => void;
  readonly problem: string | null;
  readonly row: AccountRow;
  readonly suite: SuiteRow;
}) => {
  const wanted = row.inputs.filter(wantedNow);
  const asked = wanted.filter((input) => input.asked !== undefined);
  const called = calledIn(suite, row);
  return (
    <Dialog
      description={<AccountName called={called} />}
      footer={
        asked.length > 0 && (
          <Button
            aria-label={`Not now: stop asking ${called.tag} for this`}
            onClick={() => {
              give.putAwayInputs(suite, row, asked);
              onClose();
            }}
            variant="ghost"
          >
            Not now
          </Button>
        )
      }
      logo={logo}
      onClose={onClose}
      open={wanted.length > 0}
      title={`${suite.name} needs something from you`}
    >
      {[...new Set(wanted.map(whyAsked))].map((why) => (
        <p className="text-pretty" key={why}>
          {why}
        </p>
      ))}
      {wanted.map((input) => (
        <OneInput
          give={give}
          input={input}
          key={`${input.service}:${input.name}`}
          row={row}
          suite={suite}
        />
      ))}
      <Said said={problem ?? undefined} />
    </Dialog>
  );
};
