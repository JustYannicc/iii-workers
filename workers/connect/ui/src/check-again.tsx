// When an account was last checked, kept true while the page is open, with Check now beside it. And
// what an account's row offers when the person signed in and it could not be confirmed: Check again
// first, then the row's own Sign in again, then Discard. Nothing here starts a sign-in.
import { Button } from "console-blocks/ui/button";
import { useAtomSet } from "iii-effect-ui/react";
import { useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import { accountTitle, canCheckNow, checkLine, QUIET } from "./look.ts";
import type { Manage } from "./manage.tsx";
import { useOneSend } from "./one-send.ts";
import { checkNow } from "./state.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

/** How often the page's "minutes ago" are said again. */
const TICK_MS = 20_000;

// One clock for every row of the page: it runs only while a row is drawn.
const clock = { listeners: new Set<() => void>(), now: Date.now() };
let ticking: ReturnType<typeof setInterval> | undefined;
const tick = () => {
  clock.now = Date.now();
  for (const listener of clock.listeners) {
    listener();
  }
};
const watchClock = (listener: () => void) => {
  if (clock.listeners.size === 0) {
    clock.now = Date.now();
    ticking = setInterval(tick, TICK_MS);
  }
  clock.listeners.add(listener);
  return () => {
    clock.listeners.delete(listener);
    if (clock.listeners.size === 0) {
      clearInterval(ticking);
    }
  };
};

/** The time now, as every row of the page says it. */
export const useNow = (): number =>
  useSyncExternalStore(
    watchClock,
    () => clock.now,
    () => clock.now
  );

/** A line saying when something was checked, and the button that checks it again. */
export const CheckedLine = ({
  children,
  label,
  onCheck,
}: {
  /** The line; none while the badge says it all. */
  children: string | undefined;
  /** What the button checks, for a reader who cannot see the row. */
  label: string;
  /** Left out where nothing can be checked from here. */
  onCheck?: (() => Promise<void>) | undefined;
}) => {
  const { busy, inFlight, send } = useOneSend();
  if (children === undefined && onCheck === undefined) {
    return null;
  }
  return (
    <p className={`${QUIET} flex flex-wrap items-center gap-x-2`}>
      {children}
      {onCheck !== undefined && (
        <Button
          aria-label={label}
          className="h-auto p-0"
          disabled={busy}
          onClick={() => {
            if (!inFlight()) {
              void send(onCheck);
            }
          }}
          size="sm"
          variant="link"
        >
          {busy ? "Checking…" : "Check now"}
        </Button>
      )}
    </p>
  );
};

/** When an account was last checked, with Check now. */
export const LastChecked = ({
  row,
  suite,
}: {
  row: AccountRow;
  suite: SuiteRow;
}) => {
  const now = useNow();
  const { account } = row;
  const check = useAtomSet(checkNow({ account, service: suite.id }), {
    mode: "promise",
  });
  return (
    <CheckedLine
      label={`Check ${accountTitle(row).title} at ${suite.name} now`}
      onCheck={
        canCheckNow(suite, row)
          ? async () => {
              await check({ suite, who: accountTitle(row).title });
            }
          : undefined
      }
    >
      {checkLine(suite, row, now)}
    </CheckedLine>
  );
};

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
