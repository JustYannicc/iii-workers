// The service's row as the page knows it: the accounts of all its ways in, one list, the sign-ins
// that are open while no dialog shows them, and what the last try of each way said.
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomValue, useBroadcasting } from "iii-effect-ui/react";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import type { Start } from "../actions.ts";
import { askedKey } from "../asked-again.ts";
import type { Manage } from "../manage.ts";
import { useIsOld } from "../outdated.tsx";
import { removingIn } from "../removing.ts";
import {
  askedAgain,
  removingNow,
  serviceLimits,
  websiteTries,
} from "../state.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import type { AheadAt } from "./ahead.ts";
import { Said } from "./app-form.tsx";
import type { Entrance } from "./entrance.ts";
import type { MenuEntry } from "./flow.ts";
import { serviceFrom } from "./from-rows.ts";
import { withLimit } from "./limit.ts";
import { OpenBeside } from "./open-beside.tsx";
import { OwnBrowserButton } from "./own-browser-button.tsx";
import { ServiceRow } from "./service-row.tsx";
import type { Account, Service } from "./service.ts";
import { SwitchWatch } from "./switch-watch.tsx";
import {
  accountsThrough,
  asEntries,
  problemLeft,
  withoutEntry,
} from "./ways.ts";
import type { AskingOf } from "./ways.ts";

const takesOwn = (suite: SuiteRow) =>
  serviceFrom(suite).ownBrowser !== undefined;

/** Why something failed that no dialog said already, such as a removal. */
const SaidOnRow = ({
  inDialog,
  onOwnBrowser,
  problem,
}: {
  /** Hands over the sign-in of the person's own browser, after a new one failed. */
  readonly onOwnBrowser: (() => void) | undefined;
  /** Whether the dialog is open, which says it itself. */
  readonly inDialog: boolean;
  readonly problem: string | null;
}) => {
  const live = useBroadcasting();
  const [last, setLast] = useState({ live, problem, wasRead: false });
  // The same sentence in its other reading is no other one.
  const isSame = problem === last.problem || live !== last.live;
  const wasRead = problem !== null && (inDialog || (last.wasRead && isSame));
  if (
    last.live !== live ||
    last.problem !== problem ||
    last.wasRead !== wasRead
  ) {
    setLast({ live, problem, wasRead });
  }
  return problem === null || wasRead ? null : (
    <>
      <Said said={problem} />
      <OwnBrowserButton onPress={onOwnBrowser} />
    </>
  );
};

/** What the row says of a way in beside the service's own. */
const NoteOf = ({ suite }: { readonly suite: SuiteRow }) => {
  const { blocked, note = blocked } = serviceFrom(suite);
  return note === undefined ? null : (
    <p className="text-muted-foreground text-pretty">{note}</p>
  );
};

export const AccountsRow = ({
  about,
  entrances,
  inDialog,
  logo,
  manage,
  now,
  onAdd,
  onCancel,
  onFix,
  onGive,
  onMenu,
  onOffer,
  onOwnBrowser,
  onStart,
  onSwitchOn,
  saidIn,
  switching,
}: {
  /** What stands beside the dialog's sign-in, while it waits on the row. */
  readonly about: ReactNode;
  /** The service's ways in, its own first. */
  readonly entrances: readonly [Entrance, ...Entrance[]];
  /** The way whose sign-in the dialog shows: the row says nothing of it. */
  readonly inDialog: string | undefined;
  readonly logo: ReactNode;
  readonly manage: Manage;
  readonly now: number;
  readonly onAdd: () => void;
  readonly onCancel: (at: Entrance, row: AccountRow | undefined) => void;
  readonly onFix: (at: Entrance, account: Account) => void;
  /** Opens what a worker asked for ahead. */
  readonly onGive: (at: Entrance, account: string, asked: AheadAt) => void;
  readonly onMenu: (at: Entrance, account: string, entry: MenuEntry) => void;
  /** Signs in to a website for an account of the service. */
  readonly onOffer: (at: Entrance, account: string) => void;
  /** The person hands over the sign-in of their own browser in the place of an open one. */
  readonly onOwnBrowser: (at: Entrance, row: AccountRow | undefined) => void;
  readonly onStart: Start;
  /** The page that switches a way's APIs on was opened. */
  readonly onSwitchOn: (at: Entrance) => void;
  /** The way whose dialog is open, which says itself what went wrong. */
  readonly saidIn: string | undefined;
  /** When that page was last opened, by way. */
  readonly switching: Readonly<Record<string, number>>;
}) => {
  const marked = useAtomValue(removingNow);
  const asked = useAtomValue(askedAgain);
  const tries = useAtomValue(websiteTries);
  const [main] = entrances;
  const limitsRead = useAtomValue(serviceLimits);
  // The row can't say how old a figure is, so it waits for this visit's. The menu shows the last ones.
  let limits = useIsOld(serviceLimits)
    ? undefined
    : Option.getOrUndefined(AsyncResult.value(limitsRead));
  if (limits?.daily !== undefined && AsyncResult.isFailure(limitsRead)) {
    // Keep dated service warnings. A cached daily count can no longer be shown as current.
    const { daily: _stale, ...vendor } = limits;
    limits = vendor;
  }
  /** What this page asked of each account of this way, and what came of it. */
  const askingAt =
    ({ suite }: Entrance): AskingOf =>
    (account) => {
      const last = asked[askedKey(suite.id, account)];
      return last && { busy: last.busy, said: last.heard?.said };
    };
  const entranceOf = (way: string | undefined): Entrance =>
    entrances.find(({ suite }) => suite.id === way) ?? main;
  return (
    <ServiceRow
      accounts={asEntries(
        entrances.flatMap((at) =>
          accountsThrough(
            at.suite,
            entrances.length > 1,
            at.wait,
            askingAt(at),
            removingIn(at.suite, marked)
          ).map((account) => withLimit(account, at.suite, limits, now))
        ),
        entrances.map(({ suite }) => suite),
        new Map(entrances.map(({ suite, wait }) => [suite.id, wait]))
      )}
      checkOf={(account) => {
        const { suite } = entranceOf(account.through?.id);
        const row = suite.accounts.find((each) => each.account === account.id);
        return row && { row, suite };
      }}
      locked={main.page.locked}
      logo={logo}
      now={now}
      onAdd={onAdd}
      onFix={(account) => {
        const at = entranceOf(account.through?.id);
        const { fix } = account.status;
        // Each opens a page of its own; only what is switched on there is asked about afterwards.
        if (fix?.does === "allow") {
          return;
        }
        if (fix?.does === "switch-on") {
          onSwitchOn(at);
          return;
        }
        const row = at.suite.accounts.find(
          (each) => each.account === account.id
        );
        if (fix?.does === "confirm" && row !== undefined) {
          manage.checkAgain(at.suite, row);
          return;
        }
        onFix(at, account);
      }}
      onGive={({ id, through }, wanted) => {
        onGive(entranceOf(through?.id), id, wanted);
      }}
      onOwnBrowserOf={({ id, status, through }) => {
        const at = entranceOf(through?.id);
        const row = at.suite.accounts.find(({ account }) => account === id);
        const { does } = status.fix ?? {};
        // Never on an account that works, nor while its own sign-in is open.
        return (does === "sign-in" || does === "confirm") &&
          row !== undefined &&
          row.openSignIn === undefined &&
          takesOwn(at.suite)
          ? () => {
              onOwnBrowser(at, row);
            }
          : undefined;
      }}
      onKept={({ id, through }) => {
        const { suite } = entranceOf(through?.id);
        const row = suite.accounts.find(({ account }) => account === id);
        if (row !== undefined) {
          manage.checkAgain(suite, row);
        }
      }}
      onMenu={({ id, through }, entry) => {
        onMenu(entranceOf(through?.id), id, entry);
      }}
      onOffer={({ id }: Account, website: Service) => {
        onOffer(entranceOf(website.id), id);
      }}
      service={serviceFrom(main.suite)}
      without={withoutEntry(main.suite)}
    >
      {entrances.map((at) => (
        <Fragment key={at.suite.id}>
          <OpenBeside
            {...(inDialog === at.suite.id ? { ...at, wait: undefined } : at)}
            going={removingIn(at.suite, marked)}
            manage={manage}
            onCancel={(row) => {
              onCancel(at, row);
            }}
            onOwnBrowser={(row) => {
              onOwnBrowser(at, row);
            }}
            onStart={onStart}
          >
            {saidIn === at.suite.id && about}
          </OpenBeside>
          <SaidOnRow
            inDialog={saidIn === at.suite.id}
            onOwnBrowser={
              // The sentence can be about a removal: only a sign-in's has another way.
              takesOwn(at.suite) && tries[at.suite.id] !== undefined
                ? () => {
                    onOwnBrowser(at, undefined);
                  }
                : undefined
            }
            problem={problemLeft(at.suite, at.problem)}
          />
          <SwitchWatch openedAt={switching[at.suite.id]} suite={at.suite} />
          {at !== main && <NoteOf suite={at.suite} />}
        </Fragment>
      ))}
    </ServiceRow>
  );
};
