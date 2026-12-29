// The dialog for one input a worker asked for ahead, or for one given so that is to be replaced. The
// person has to know whose password they type, so it names whom it is for as the page's questions
// name an account: with the email, but not on a stream or a shared screen.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { usePrivateQuestion } from "iii-effect-ui/react";
import { useState } from "react";
import type { ReactElement, ReactNode } from "react";

import { OneInput } from "../account-inputs.tsx";
import type { Give } from "../actions.ts";
import { aheadLine, askedAloud, askTitle } from "../ahead-words.ts";
import { calledIn } from "../look.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import { aheadAt, findAhead } from "./ahead.ts";
import type { AheadAt, InputAhead } from "./ahead.ts";
import { Said } from "./app-form.tsx";
import { AccountName } from "./covered.tsx";

interface ForAccount {
  readonly give: Give;
  readonly logo: ReactNode;
  /** What the last try at the service said. */
  readonly problem: string | null;
  readonly row: AccountRow;
  readonly suite: SuiteRow;
}

export const AheadDialog = ({
  give,
  input,
  logo,
  onClose,
  problem,
  row,
  suite,
}: ForAccount & {
  readonly input: InputAhead;
  readonly onClose: () => void;
}) => {
  const { live } = usePrivateQuestion();
  const { ahead } = input;
  const { for: _whom, ...unnamed } = ahead;
  return (
    <Dialog
      description={<AccountName called={calledIn(suite, row)} />}
      footer={
        ahead.given === true ? (
          <Button onClick={onClose} variant="ghost">
            Cancel
          </Button>
        ) : (
          <Button
            aria-label={`Stop asking for ${askedAloud(input, ahead, live)}`}
            onClick={() => {
              give.putAwayInputs(suite, row, [input]);
              onClose();
            }}
            variant="ghost"
          >
            Stop asking
          </Button>
        )
      }
      logo={logo}
      onClose={onClose}
      open
      title={askTitle(input, ahead, live)}
    >
      {ahead.refused === true && (
        <p className="text-pretty">{aheadLine(input, unnamed, live)}</p>
      )}
      {/* Another person's is another form: nothing typed for the one before is left in it. */}
      <OneInput
        give={give}
        input={input}
        key={ahead.for?.id}
        row={row}
        suite={suite}
      />
      <Said said={problem ?? undefined} />
    </Dialog>
  );
};

interface ReplacesInput {
  readonly dialog: ReactElement | undefined;
  /** Opens the form for another in its place. */
  readonly onReplace: (input: InputAhead) => void;
}

/**
 * Replacing one that is given, in place of the dialog that lists it: back to the list once connect
 * has the new one, or once the one before is used or over.
 */
export const useReplaceInput = (shown: ForAccount): ReplacesInput => {
  const [at, setAt] = useState<AheadAt>();
  const input = at && findAhead(shown.row, at);
  if (at !== undefined && input === undefined) {
    setAt(undefined);
  }
  return {
    dialog: input && (
      <AheadDialog
        {...shown}
        input={input}
        onClose={() => {
          setAt(undefined);
        }}
      />
    ),
    onReplace: (chosen) => {
      setAt(aheadAt(chosen));
    },
  };
};
