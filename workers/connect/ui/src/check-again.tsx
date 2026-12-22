// What an account's row offers when the person signed in and it could not be confirmed: Check again
// first, then the row's own Sign in again, then Discard. Nothing here starts a sign-in.
import { Button } from "console-blocks/ui/button";
import { useState } from "react";
import type { ReactNode } from "react";

import { accountTitle } from "./look.ts";
import type { Manage } from "./manage.tsx";
import { useOneSend } from "./one-send.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

export const CheckAgain = ({
  row,
  suite,
  manage,
  children,
}: {
  row: AccountRow;
  suite: SuiteRow;
  manage: Manage;
  /** The row's own sign-in, the lesser choice here. */
  children: ReactNode;
}) => {
  const { busy, inFlight, send } = useOneSend();
  const { title } = accountTitle(row);
  const [checking, setChecking] = useState(false);
  const press = (what: Manage["checkAgain"]) => {
    if (!inFlight()) {
      setChecking(what === manage.checkAgain);
      void send(async () => {
        await what(suite, row);
      });
    }
  };
  return (
    <>
      <Button
        aria-label={`Check the sign-in again for ${title} at ${suite.name}`}
        disabled={busy}
        onClick={() => {
          press(manage.checkAgain);
        }}
        size="sm"
      >
        {busy && checking ? "Checking…" : "Check again"}
      </Button>
      {children}
      <Button
        aria-label={`Discard the sign-in for ${title} at ${suite.name}`}
        disabled={busy}
        onClick={() => {
          press(manage.discard);
        }}
        size="sm"
        variant="ghost"
      >
        {busy && !checking ? "Discarding…" : "Discard"}
      </Button>
    </>
  );
};
