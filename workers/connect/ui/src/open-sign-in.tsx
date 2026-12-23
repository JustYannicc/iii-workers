// What an account's row offers while its website sign-in waits for the person in iii's browser:
// saying they are signed in, and the tab again. Drawn from what connect keeps of the account, so
// it is there after a reload, with the Browser panel closed and in a second window.
import { Button } from "console-blocks/ui/button";
import { useState } from "react";

import { accountAt } from "./look.ts";
import type { Manage } from "./manage.tsx";
import { useOneSend } from "./one-send.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

export const OpenSignIn = ({
  row,
  suite,
  manage,
}: {
  row: AccountRow;
  suite: SuiteRow;
  manage: Manage;
}) => {
  const { busy, inFlight, send } = useOneSend();
  const [asked, setAsked] = useState(false);
  const named = accountAt(suite, row);
  const { openTab } = manage;
  const tab = row.openSignIn?.tab;
  return (
    <>
      <Button
        aria-label={`I'm signed in: ${named}`}
        disabled={busy}
        onClick={() => {
          if (!inFlight()) {
            setAsked(true);
            void send(async () => {
              await manage.finishSignIn(suite, row);
            });
          }
        }}
        size="sm"
      >
        {busy && asked ? "Checking…" : "I'm signed in"}
      </Button>
      {tab !== undefined && openTab !== undefined && (
        <Button
          aria-label={`Open the sign-in tab of ${named}`}
          onClick={() => {
            openTab(tab);
          }}
          size="sm"
          variant="outline"
        >
          Open the tab
        </Button>
      )}
    </>
  );
};
