// A manual server keeps its own settings. Only an entry added here can be removed
// here. Every change names the revision the person saw.
import { useAtomRefresh, useAtomSet, useAtomValue } from "iii-effect-ui/react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { OpenSettings } from "../add-server.tsx";
import { openly } from "../called.ts";
import { GENERIC, SaidHere } from "../failure-words.ts";
import { CONNECTS_WITHIN_MS, openInTab } from "../mcp-accounts.ts";
import type { ManualAccount, McpServiceShown } from "../mcp-accounts.ts";
import { RemovalProblem } from "../mcp-problems.tsx";
import type { useMcpProblems } from "../mcp-problems.tsx";
import { serverChanges } from "../mcp-server-state.ts";
import { ASKS, FAILED_START, removalQuestion } from "../mcp-server-words.ts";
import type { OpenTab, Panels } from "../sign-in-tab.ts";
import { changeServer, manageMcpAccount, mcpAccountRows } from "../state.ts";
import { AccountUses } from "./account-uses.tsx";
import { FlowRow } from "./flow-row.tsx";
import { nextFlow, opened } from "./flow.ts";
import type { Flow } from "./flow.ts";
import {
  manualAccountFrom,
  manualServiceFrom,
  manualStanding,
} from "./from-mcp.ts";
import { missedNow } from "./mcp-proof.ts";
import { AccountMenu, noLimits } from "./menu-dialog.tsx";
import type { AccountMenuEntry } from "./menu-dialog.tsx";
import { CancelledError, usePresses } from "./press.ts";
import { ServerSignIn } from "./server-sign-in.tsx";

interface Open {
  readonly flow: Flow;
  /** The row's revision when the sign-in started. */
  readonly revision: string;
  /** Whether the server said since that a sign-in is open. */
  readonly seen: boolean;
  /** Whether it was open no more for as long as its client may take to start connecting. */
  readonly over?: true;
}

const useManualWait = (account: ManualAccount) => {
  const [open, setOpen] = useState<Open>();
  if (open !== undefined && !open.seen && account.pending) {
    setOpen({ ...open, seen: true });
  }
  const hasEnded =
    open?.seen === true && !account.pending && account.state !== "connecting";
  useEffect(() => {
    if (!hasEnded) {
      return;
    }
    const timer = setTimeout(() => {
      setOpen((at) => (at === undefined ? at : { ...at, over: true }));
    }, CONNECTS_WITHIN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [hasEnded]);
  return [open, setOpen] as const;
};

const ManualDetails = ({
  account,
  off,
  openTab,
  openingSettings,
  panels,
}: {
  readonly account: ManualAccount;
  readonly off: boolean;
  readonly openTab: OpenTab;
  readonly openingSettings: () => void;
  readonly panels: Panels | undefined;
}) => {
  const { server } = account;
  const changes = useAtomValue(serverChanges);
  const pending = changes.get(`pending/${server}`)?.link;
  return (
    <>
      {account.added_here === true &&
        account.pending &&
        pending?.next === "sign_in" && (
          <ServerSignIn
            account={account}
            added={pending}
            locked={off}
            openTab={openTab}
          />
        )}
      {account.asks_every_time === true && <p>{ASKS}</p>}
      {account.added_here === true && (
        <RemovalProblem server={server} revision={account.revision} />
      )}
      {/* That page has nothing for another worker's either. */}
      {panels !== undefined && account.owner === undefined && (
        <div>
          <OpenSettings
            disabled={off}
            openingSettings={openingSettings}
            panels={panels}
            server={server}
          />
        </div>
      )}
    </>
  );
};

const useManualMenu = (revision: string) => {
  const [selected, setSelected] = useState<{
    entry: AccountMenuEntry;
    revision: string;
  }>();
  const menu = selected?.revision === revision ? selected.entry : undefined;
  const setMenu = (entry: AccountMenuEntry) => {
    setSelected({ entry, revision });
  };
  return {
    menu,
    setMenu,
    closeMenu: () => {
      setSelected(undefined);
    },
  };
};

export const ManualFlow = ({
  account,
  locked,
  logo,
  now,
  openingSettings,
  openTab,
  panels,
  problems,
  shown,
}: {
  readonly account: ManualAccount;
  readonly locked: boolean;
  readonly logo: ReactNode;
  readonly now: number;
  /** Says that the person leaves for the settings, so the page reads again when they are back. */
  readonly openingSettings: () => void;
  readonly openTab: OpenTab;
  readonly panels: Panels | undefined;
  readonly problems: ReturnType<typeof useMcpProblems>;
  readonly shown: McpServiceShown;
}) => {
  const { actions, revision, server } = account;
  const manage = useAtomSet(manageMcpAccount(server), { mode: "promise" });
  const readAgain = useAtomRefresh(mcpAccountRows);
  const [managing, setManaging] = useState(false);
  const remove = useAtomSet(changeServer);
  const changes = useAtomValue(serverChanges);
  const removal = changes.get(`remove/${server}`);
  const busy = managing || removal?.busy !== undefined;
  const off = busy || locked;
  const cannotSignIn = off || !actions.includes("sign_in");
  const host = account.added_here === true ? account.host : undefined;
  // When a check asked for here was not made.
  const [missed, setMissed] = useState<number>();
  const [open, setOpen] = useManualWait(account);
  const { menu, setMenu, closeMenu } = useManualMenu(revision);
  const presses = usePresses();
  const service = manualServiceFrom(shown, account, panels !== undefined);
  const listed = manualAccountFrom(
    account,
    busy,
    missedNow(missed, now, account)
  );
  const problem = problems.messages.get(server);
  const flow =
    open === undefined
      ? undefined
      : nextFlow(
          open.flow,
          manualStanding({
            account,
            over: open.over === true,
            pending: busy,
            problem,
            revision: open.revision,
            seen: open.seen,
          })
        );

  const run = async (step: () => Promise<void>) => {
    problems.report(server);
    setManaging(true);
    try {
      await step();
    } catch (error) {
      if (!(error instanceof CancelledError)) {
        problems.report(
          server,
          error instanceof SaidHere ? error.message : GENERIC
        );
      }
    }
    setManaging(false);
  };
  const signIn = () => {
    const wanted = presses.take();
    setOpen({ flow: opened(service, []), revision, seen: false });
    const tab = openTab();
    void run(async () => {
      await openInTab(tab, async () => {
        const { authorize_url } = await wanted(
          manage({ action: "sign_in", revision })
        );
        if (authorize_url === undefined || authorize_url === "") {
          throw new SaidHere({
            message: FAILED_START,
          });
        }
        return authorize_url;
      });
    });
  };
  const reconnect = () => {
    void run(async () => {
      await manage({ action: "reconnect", revision });
    });
  };
  const again = () => {
    if (actions.includes("sign_in")) {
      signIn();
    } else {
      reconnect();
    }
  };
  const close = () => {
    presses.drop();
    // The person has read why it did not go through: the row does not say it once more.
    problems.report(server);
    setOpen(undefined);
  };

  return (
    <>
      <FlowRow
        accounts={[
          { ...listed, readOnlyUses: account.blocked === "cant_check" },
        ]}
        checkOf={() => ({
          mcp: { revision, server },
          onAsked: (asked) => {
            setMissed(asked ? undefined : Date.now());
          },
        })}
        dialog={{
          onClose: close,
          onConnect: signIn,
          onHappen: signIn,
          onOpenAgain: cannotSignIn ? undefined : signIn,
          saving: cannotSignIn,
        }}
        flow={flow}
        locked={off}
        beside={host === undefined ? undefined : server}
        single={account.added_here === true}
        logo={logo}
        now={now}
        onAdd={() => {
          // Its one account is all it has: the button is off.
        }}
        onFix={({ status }) => {
          if (status.fix?.does === "remove") {
            setMenu("remove");
          } else if (status.fix?.does === "sign-in") {
            again();
          } else if (actions.includes("reconnect")) {
            reconnect();
          } else {
            readAgain();
          }
        }}
        onMenu={(_account, entry) => {
          if (entry === "again") {
            again();
          } else if (entry !== "app" && entry !== "default") {
            setMenu(entry);
          }
        }}
        own={server}
        service={service}
      >
        <ManualDetails
          account={account}
          off={off}
          openTab={openTab}
          openingSettings={openingSettings}
          panels={panels}
        />
        {flow === undefined && problems.renderError(server)}
      </FlowRow>
      {menu !== undefined && (
        <AccountMenu
          called={openly(host ?? server)}
          entry={menu}
          from={service.name}
          limits={noLimits(server)}
          logo={logo}
          onClose={closeMenu}
          onRename={() => "Its name is changed in its settings."}
          removal={{
            // Keep the question open on a failed read, but never act on stale data.
            disabled: off || listed.cannot?.includes("remove") === true,
            onRemove: () => {
              if (account.added_here === true) {
                remove({ action: "remove", server, revision });
                return;
              }
              void run(async () => {
                await manage({ action: "sign_out", revision });
              });
            },
            says: () =>
              account.added_here === true
                ? removalQuestion(host ?? server)
                : `This signs ${server} out, and ends a sign-in that is still open. It stays set up on this console's MCP page.`,
          }}
          uses={
            <AccountUses
              // A list that could not be read says nothing of now, whatever its row still holds.
              agents={
                account.blocked === "cant_check"
                  ? "unknown"
                  : (account.agents ?? "unknown")
              }
              called={openly(server)}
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
