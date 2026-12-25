// The list at the top of the page (ends-list.tsx), in its place. Sign in again there does what the
// account's own row does; an account whose row offers no sign-in now is shown there, which says why.
import { useCallback, useEffect, useRef, useState } from "react";

import type { Give } from "./actions.ts";
import { useSettledPress } from "./double-press.ts";
import { endKey } from "./ends-accounts.ts";
import type { ListedEnd } from "./ends-accounts.ts";
import { EndsList } from "./ends-list.tsx";
import type { EndsAccount } from "./ends-words.ts";
import { appOf } from "./look.ts";
import { statusFrom } from "./one-flow/account-status.ts";
import { EditApp } from "./one-flow/edit-app.tsx";
import { usePressRow } from "./row-presses.tsx";
import type { SuiteRow } from "./suites.ts";

/** Where the list can take the person on the page. */
export interface Reach {
  /** Shows the row a service's accounts are on and focuses it, then does `next`. */
  readonly show: (service: string, next?: () => void) => void;
  /** Opens the Needs attention tab. */
  readonly handleMore: () => void;
}

/** What an account's row calls it by: its entry's full name for an MCP server's. */
const rowId = (at: ListedEnd): string =>
  at.from === "mcp" ? at.account.server : at.shown.account;

/**
 * How long a change can wait for its read: the page reads again at most once a second
 * (iii-effect-ui's changes), and the read then has to begin.
 */
const HELD_READ_MS = 1500;

/**
 * The accounts whose sign-in is open, and those whose sign-in just ended, until the lists were read
 * since: before that a line would come back for one that works by now.
 */
const useSigningIn = (
  all: readonly ListedEnd[],
  reading: boolean
): ReadonlySet<string> => {
  const open = all.flatMap(({ shown }) =>
    shown.signingIn === true ? [endKey(shown)] : []
  );
  const now = JSON.stringify(open);
  const [last, setLast] = useState({ now, open });
  const [ended, setEnded] = useState<readonly string[]>([]);
  // Whether the read for what ended has begun by now, if one was held back.
  const [begun, setBegun] = useState(false);
  if (last.now !== now) {
    setLast({ now, open });
    setEnded([...ended, ...last.open].filter((key) => !open.includes(key)));
    setBegun(false);
  } else if (ended.length > 0 && begun && !reading) {
    setEnded([]);
  }
  useEffect(() => {
    if (ended.length === 0) {
      return;
    }
    const timer = setTimeout(() => {
      setBegun(true);
    }, HELD_READ_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [ended]);
  return new Set([...open, ...ended]);
};

/** The app whose form the list opened, and the sign-in it is shown for. */
interface AskedApp {
  readonly ref: string;
  readonly suite: string;
}

/** That app's sign-in as the lists have it now, while they still have the app. */
const suiteOf = (
  all: readonly ListedEnd[],
  asked: AskedApp | undefined
): SuiteRow | undefined => {
  const at = all.find(
    (each) =>
      each.from === "suite" &&
      each.suite.id === asked?.suite &&
      each.suite.clients?.some(({ ref }) => ref === asked.ref) === true
  );
  return at?.from === "suite" ? at.suite : undefined;
};

export const NeedsYou = ({
  all,
  give,
  problems,
  reach,
  reading,
}: {
  /** Every account of the page (listedEnds). */
  all: readonly ListedEnd[];
  give: Give;
  /** What the last try of each service said. */
  problems: Readonly<Record<string, string>>;
  reach: Reach;
  /** Whether a list the accounts come from is being read again. */
  reading: boolean;
}) => {
  const pressRow = usePressRow();
  const [pressed, setPressed] = useState<EndsAccount>();
  // The app itself, not the account: what is typed is for this one, whatever the lists say next.
  const [asked, setAsked] = useState<AskedApp>();
  const askedSuite = suiteOf(all, asked);
  if (asked !== undefined && askedSuite === undefined) {
    setAsked(undefined);
  }
  const closeForm = useCallback(() => {
    setAsked(undefined);
  }, []);
  const signingIn = useSigningIn(all, reading);
  const { lineGone, pressed: settlePress } = useSettledPress();
  const started =
    pressed !== undefined && signingIn.has(endKey(pressed))
      ? pressed
      : undefined;
  const followed = useRef<EndsAccount>(undefined);
  // Its line and the button pressed are gone, once for each press.
  useEffect(() => {
    if (started === undefined || started === followed.current) {
      return;
    }
    followed.current = started;
    lineGone();
  }, [lineGone, started]);
  return (
    <>
      <EndsList
        accounts={all.map(({ shown }) => ({
          ...shown,
          signingIn: signingIn.has(endKey(shown)),
        }))}
        onMore={() => {
          settlePress();
          reach.handleMore();
        }}
        onRenew={(account) => {
          settlePress();
          setPressed(account);
          const at = all.find(({ shown }) => endKey(shown) === endKey(account));
          // A link opens its page either way. Its row then asks whether the account works, where that
          // is the row's own button too.
          if (
            at === undefined ||
            (at.from === "suite" &&
              account.wants?.what === "apis" &&
              statusFrom(at.suite, at.row).fix?.does !== "switch-on")
          ) {
            return;
          }
          // The row first, so that closing its dialog leaves the person there.
          reach.show(account.service, () => {
            const app =
              at.from === "suite" && at.opensForm
                ? appOf(at.suite, at.row)
                : undefined;
            if (at.from === "suite" && app !== undefined) {
              setAsked({ ref: app.ref, suite: at.suite.id });
            } else {
              pressRow(account.service, rowId(at));
            }
          });
        }}
        onShow={({ service }) => {
          settlePress();
          reach.show(service);
        }}
      />
      {asked !== undefined && askedSuite !== undefined && (
        <EditApp
          editing={asked.ref}
          give={give}
          key={`${asked.suite} ${asked.ref}`}
          onClose={closeForm}
          problem={problems[asked.suite]}
          suite={askedSuite}
        />
      )}
    </>
  );
};
