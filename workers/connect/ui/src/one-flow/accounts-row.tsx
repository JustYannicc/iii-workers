// The service's row as the page knows it: the accounts of all its ways in, one list, the sign-ins
// that are open while no dialog shows them, and what the last try of each way said.
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtomValue } from "iii-effect-ui/react";
import { Fragment, useState } from "react";
import type { ReactNode } from "react";

import type { Start } from "../actions.ts";
import type { Manage } from "../manage.ts";
import { useOneSend } from "../one-send.ts";
import { useIsOld } from "../outdated.tsx";
import { removingIn } from "../removing.ts";
import { removingNow, serviceLimits } from "../state.ts";
import type { AccountRow, SuiteRow } from "../suites.ts";
import { Said } from "./app-form.tsx";
import type { Entrance } from "./entrance.ts";
import type { MenuEntry } from "./flow.ts";
import { serviceFrom } from "./from-rows.ts";
import { withLimit } from "./limit.ts";
import { OpenBeside } from "./open-beside.tsx";
import { ServiceRow } from "./service-row.tsx";
import type { Account } from "./service.ts";
import { SwitchWatch } from "./switch-watch.tsx";
import { accountsThrough, problemLeft } from "./ways.ts";
import type { Asking } from "./ways.ts";

/** Why something failed that no dialog said already, such as a removal. */
const SaidOnRow = ({
  inDialog,
  problem,
}: {
  /** Whether the dialog is open, which says it itself. */
  readonly inDialog: boolean;
  readonly problem: string | null;
}) => {
  const [read, setRead] = useState<string | null>(null);
  const seen = inDialog || problem === null ? problem : read;
  if (seen !== read) {
    setRead(seen);
  }
  return problem === null || problem === seen ? null : <Said said={problem} />;
};

/** What the row says of a way in beside the service's own. */
const NoteOf = ({ suite }: { readonly suite: SuiteRow }) => {
  const { blocked, note = blocked } = serviceFrom(suite);
  return note === undefined ? null : (
    <p className="text-muted-foreground text-pretty">{note}</p>
  );
};

/** A way without the accounts that are being removed: an open sign-in of theirs offers nothing. */
const withoutThose = (at: Entrance, going: readonly string[]): Entrance =>
  going.length === 0
    ? at
    : {
        ...at,
        suite: {
          ...at.suite,
          accounts: at.suite.accounts.filter(
            ({ account }) => !going.includes(account)
          ),
        },
        wait:
          at.wait?.account !== undefined && going.includes(at.wait.account)
            ? undefined
            : at.wait,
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
  onMenu,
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
  readonly onMenu: (at: Entrance, account: string, entry: MenuEntry) => void;
  readonly onStart: Start;
  /** The page that switches a way's APIs on was opened. */
  readonly onSwitchOn: (at: Entrance) => void;
  /** The way whose dialog is open, which says itself what went wrong. */
  readonly saidIn: string | undefined;
  /** When that page was last opened, by way. */
  readonly switching: Readonly<Record<string, number>>;
}) => {
  const { busy, inFlight, send } = useOneSend();
  const marked = useAtomValue(removingNow);
  const [asked, setAsked] = useState<{
    readonly account: string;
    readonly way: string;
  }>();
  const [main] = entrances;
  const limitsRead = useAtomValue(serviceLimits);
  // The row can't say how old a figure is, so it waits for this visit's. The menu shows the last ones.
  const limits = useIsOld(serviceLimits)
    ? undefined
    : Option.getOrUndefined(AsyncResult.value(limitsRead));
  /** What this page last asked of an account of this way, and what came of it. */
  const askingAt = ({ problem, suite }: Entrance): Asking | undefined =>
    asked?.way === suite.id ? { ...asked, busy, said: problem } : undefined;
  const entranceOf = (way: string | undefined): Entrance =>
    entrances.find(({ suite }) => suite.id === way) ?? main;
  const checkAgain = (suite: SuiteRow, row: AccountRow) => {
    if (!inFlight()) {
      setAsked({ account: row.account, way: suite.id });
      void send(async () => {
        await manage.checkAgain(suite, row);
      });
    }
  };
  return (
    <ServiceRow
      accounts={entrances.flatMap((at) =>
        accountsThrough(
          at.suite,
          entrances.length > 1,
          at.wait,
          askingAt(at),
          removingIn(at.suite, marked)
        ).map((account) => withLimit(account, at.suite, limits, now))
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
          checkAgain(at.suite, row);
          return;
        }
        onFix(at, account);
      }}
      onMenu={({ id, through }, entry) => {
        onMenu(entranceOf(through?.id), id, entry);
      }}
      service={serviceFrom(main.suite)}
    >
      {entrances.map((at) => (
        <Fragment key={at.suite.id}>
          <OpenBeside
            {...withoutThose(
              inDialog === at.suite.id ? { ...at, wait: undefined } : at,
              removingIn(at.suite, marked)
            )}
            manage={manage}
            onCancel={(row) => {
              onCancel(at, row);
            }}
            onStart={onStart}
          >
            {saidIn === at.suite.id && about}
          </OpenBeside>
          <SaidOnRow
            inDialog={saidIn === at.suite.id}
            problem={problemLeft(at.suite, at.problem, askingAt(at))}
          />
          <SwitchWatch openedAt={switching[at.suite.id]} suite={at.suite} />
          {at !== main && <NoteOf suite={at.suite} />}
        </Fragment>
      ))}
    </ServiceRow>
  );
};
