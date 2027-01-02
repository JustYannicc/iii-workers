// The row of a service whose own worker signs its accounts in, wired to its atoms (steps-state.ts).
// The sign-in is this page's and lives in those atoms: the dialog shows the step it is on, moves on
// by itself, and is there again when the row is drawn anew. A tab of iii's browser a step names opens
// beside the page, so that step waits on the row and not in a dialog over it.
import { useAtomSet, useAtomValue, useBroadcasting } from "iii-effect-ui/react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { openly } from "../called.ts";
import { useIsOld } from "../outdated.tsx";
import { BROWSER_PAGE } from "../sign-in-tab.ts";
import type { Panels } from "../sign-in-tab.ts";
import {
  answersOnce,
  cancelOf,
  driveOf,
  forgetProblems,
  forgetStepAccount,
  phases,
  renameProblems,
  renameStepAccount,
  stepRows,
} from "../steps-state.ts";
import type { Drive } from "../steps-state.ts";
import {
  IDLE,
  removalSays,
  stepCalled,
  tidyTitle,
  whyNotStepTitle,
} from "../steps.ts";
import type { StepRow } from "../steps.ts";
import type { Mutable } from "../suites.ts";
import { AccountUses } from "./account-uses.tsx";
import type { Retry } from "./dialog-footer.tsx";
import { FlowRow, WaitingBeside } from "./flow-row.tsx";
import { nextFlow, opened } from "./flow.ts";
import {
  stepAccountsFrom,
  stepServiceFrom,
  stepStanding,
  waits,
} from "./from-steps.ts";
import type { Problems } from "./from-steps.ts";
import { AccountMenu, noLimits } from "./menu-dialog.tsx";
import type { AccountMenuEntry } from "./menu-dialog.tsx";
import { OwnBrowserButton } from "./own-browser-button.tsx";
import { OwnStep } from "./own-step.tsx";
import { Unconfirmed } from "./unconfirmed.tsx";
import { useStepOwn } from "./use-step-own.ts";

/** What was said of a row's accounts, by account, from what is kept by `service/account`. */
const ofRow = (problems: Problems, service: string): Problems =>
  Object.fromEntries(
    Object.entries(problems).flatMap(([key, why]) =>
      key.startsWith(`${service}/`)
        ? [[key.slice(service.length + 1), why]]
        : []
    )
  );

type Start = Extract<Drive, { readonly kind: "start" }>;

/** A sign-in started here: which account's it is, and the accounts it started beside. */
interface Open {
  readonly before: ReadonlySet<string>;
  /** Its phone still lists the link it has: a new one leaves that entry there. */
  readonly linked?: boolean;
  readonly own: string | undefined;
}

export const StepFlow = ({
  heading,
  logo,
  now,
  panels,
  row,
}: {
  readonly heading?: string | undefined;
  readonly logo: ReactNode;
  readonly now: number;
  readonly panels: Panels | undefined;
  readonly row: StepRow;
}) => {
  const { id, name } = row;
  const phase = useAtomValue(phases)[id] ?? IDLE;
  const reading = useAtomValue(stepRows).waiting;
  const locked = useIsOld(stepRows);
  const kept = ofRow(useAtomValue(forgetProblems), id);
  const renaming = ofRow(useAtomValue(renameProblems), id);
  const drive = useAtomSet(driveOf(id));
  const cancel = useAtomSet(cancelOf(id));
  const forget = useAtomSet(forgetStepAccount);
  const rename = useAtomSet(renameStepAccount);
  // By account, when it was last checked as a check of it got no answer: said until a newer one.
  const [missed, setMissed] = useState<Problems>({});
  const [open, setOpen] = useState<Open>();
  const [linkedAgain, setLinkedAgain] = useState<string>();
  const [menu, setMenu] = useState<{
    readonly account: string;
    readonly entry: AccountMenuEntry;
  }>();
  const live = useBroadcasting();
  const service = stepServiceFrom(row);
  const accounts = stepAccountsFrom(row, {
    busy: waits(phase),
    kept,
    linkedAgain,
    live,
    missed,
    now,
    renaming,
  });
  const ids = new Set(accounts.map((each) => each.id));

  const tab = phase.kind === "browser" ? phase.tab : undefined;
  const openTab = (which: string) => {
    panels?.open({ context: { sessionId: which }, pageId: BROWSER_PAGE });
  };
  // The tab opens beside the page as soon as the step names it.
  useEffect(() => {
    if (tab !== undefined) {
      panels?.open({ context: { sessionId: tab }, pageId: BROWSER_PAGE });
    }
  }, [panels, tab]);

  // A row drawn anew while its sign-in goes on, in another tab of the page, still shows it.
  const going =
    open ??
    (phase.kind === "idle"
      ? undefined
      : {
          before: ids,
          own:
            "account" in phase &&
            phase.account !== undefined &&
            ids.has(phase.account)
              ? phase.account
              : undefined,
        });
  const stands =
    going === undefined
      ? undefined
      : stepStanding({ ...going, accounts, phase, reading, service: name });
  // It ended with no account: a later one is another sign-in's, and no result of this one.
  if (open !== undefined && stands === undefined) {
    setOpen(undefined);
  }
  const flow =
    stands === undefined ? undefined : nextFlow(opened(service, []), stands);

  const start = (own: string | undefined, replace = false) => {
    setLinkedAgain(undefined);
    setOpen({
      before: ids,
      linked: row.accounts.some(
        ({ account, ends }) => account === own && ends?.open_app === true
      ),
      own,
    });
    const asked: Mutable<Start> = { kind: "start" };
    if (own !== undefined) {
      asked.account = own;
    }
    if (replace) {
      asked.replace = true;
    }
    drive(asked);
  };
  const own = useStepOwn(service, start);
  /** Hands over the sign-in of the person's own browser in the place of the one that goes on. */
  const bringOwn = () => {
    const account = going?.own;
    setOpen(undefined);
    if (phase.kind !== "idle") {
      cancel(null);
    }
    own.start(account);
  };
  const offered = service.ownBrowser === undefined ? undefined : bringOwn;
  const close = () => {
    own.leave();
    if (open?.linked === true && stands?.type === "connected") {
      setLinkedAgain(open.own);
    }
    setOpen(undefined);
    if (phase.kind !== "idle") {
      cancel(null);
    }
  };
  /** The way on from a sign-in that stopped, each its own. */
  const retryOf = (): Retry => {
    if (phase.kind === "elsewhere") {
      return {
        onPress: () => {
          start(phase.account, true);
        },
        words: "Start here instead",
      };
    }
    return {
      onPress: () => {
        if (phase.kind === "away") {
          drive({ kind: "retry" });
        } else {
          start(going?.own);
        }
      },
      words: "Try again",
    };
  };

  const step = (
    <OwnStep
      name={name}
      onAnswer={(values) => {
        drive({ answers: answersOnce(values), kind: "answer" });
      }}
      onInstead={(input) => {
        drive({ input, kind: "instead" });
      }}
      onOpenTab={openTab}
      phase={phase}
    />
  );
  const picked = row.accounts.find(({ account }) => account === menu?.account);
  const called =
    picked === undefined ? openly(name) : stepCalled(row, picked, live);
  const closeMenu = () => {
    setMenu(undefined);
  };
  return (
    <>
      <FlowRow
        accounts={accounts}
        busy={waits(phase)}
        dialog={{
          brought: own.brought,
          onClose: close,
          onConnect: () => {
            start(going?.own);
          },
          onBring: offered,
          onHappen: () => {
            start(going?.own);
          },
          retry: retryOf(),
          shows: step,
        }}
        flow={own.flow ?? (tab === undefined ? flow : undefined)}
        checkOf={({ id: account }) => ({
          account,
          onAnswered: (answered) => {
            const last = row.accounts.find(
              (each) => each.account === account
            )?.checked_at;
            setMissed((before) =>
              Object.fromEntries([
                ...Object.entries(before).filter(([each]) => each !== account),
                ...(answered ? [] : [[account, last ?? ""] as const]),
              ])
            );
          },
          service: id,
        })}
        heading={heading}
        locked={locked}
        logo={logo}
        now={now}
        onAdd={() => {
          start(undefined);
        }}
        onFix={({ id: account, status }) => {
          if (status.fix?.does === "sign-in") {
            start(account);
          } else {
            // The person agreed to this removal already: it is asked of its worker once more.
            forget({ account, service: id });
          }
        }}
        onMenu={({ id: account }, entry) => {
          if (entry === "again") {
            start(account);
          } else if (entry !== "app" && entry !== "default") {
            setMenu({ account, entry });
          }
        }}
        own={going?.own}
        service={service}
      >
        {tab !== undefined && (
          <WaitingBeside onCancel={close} service={service} shows={step}>
            <OwnBrowserButton onPress={offered} />
          </WaitingBeside>
        )}
        <Unconfirmed locked={locked} row={row} />
      </FlowRow>
      {menu !== undefined && picked !== undefined && (
        <AccountMenu
          called={called}
          entry={menu.entry}
          from={name}
          limits={noLimits(name)}
          logo={logo}
          onClose={closeMenu}
          onRename={(typed) => {
            const title = tidyTitle(typed);
            const why = whyNotStepTitle(row, picked, title, live);
            if (why === null) {
              rename({ account: menu.account, service: id, title });
            }
            return why;
          }}
          onUnname={() => {
            rename({ account: menu.account, service: id });
          }}
          removal={{
            onRemove: () => {
              forget({ account: menu.account, service: id });
            },
            says: (who) => removalSays(name, row.removing, who),
          }}
          uses={
            <AccountUses
              called={called}
              logo={logo}
              onClose={closeMenu}
              service={service}
            />
          }
        />
      )}
    </>
  );
};
