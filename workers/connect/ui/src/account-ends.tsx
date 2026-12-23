// When an account ends unless its person does something: one line under its state while it is time,
// with the one action that renews it. The caller passes what the action starts, and leaves this out
// while a sign-in of the account is open.
import { Button } from "console-blocks/ui/button";

import { endsLine, renewWords } from "./ends-words.ts";
import type { AccountEnd, RenewKind } from "./ends-words.ts";
import { QUIET } from "./look.ts";

export const AccountEnds = ({
  ends,
  how,
  name,
  onRenew,
}: {
  ends: AccountEnd | undefined;
  how: RenewKind;
  /** The service, as its row names it. */
  name: string;
  onRenew: () => void;
}) => {
  if (ends?.soon !== true) {
    return null;
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className={QUIET}>{endsLine(ends, name)}</p>
      {ends.open_app !== true && (
        <Button onClick={onRenew} size="sm" variant="outline">
          {renewWords(how)}
        </Button>
      )}
    </div>
  );
};
