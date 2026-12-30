// The row of a server set up on the console's own MCP page: connect signs it in and out, and tries
// it again, with the settings it has. That page owns its edits and its approval, so nothing here
// replaces an entry, and every call names the revision the row showed.
import { Button } from "console-blocks/ui/button";
import { useAtomRefresh, useAtomSet } from "iii-effect-ui/react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { openly } from "../called.ts";
import { GENERIC, SaidHere } from "../failure-words.ts";
import { openInTab } from "../mcp-accounts.ts";
import type { ManualAccount, McpServiceShown } from "../mcp-accounts.ts";
import type { useMcpProblems } from "../mcp-problems.tsx";
import type { OpenTab, Panels } from "../sign-in-tab.ts";
import { manageMcpAccount, mcpAccountRows } from "../state.ts";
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

interface Open {
  readonly flow: Flow;
  /** The row's revision when the sign-in started. */
  readonly revision: string;
  /** Whether the server said since that a sign-in is open. */
  readonly seen: boolean;
  /** Whether it was open no more for as long as its client may take to start connecting. */
  readonly over?: true;
}

/**
 * How long a client may take from the end of a sign-in until it connects with it: it fetches the
 * token first. While it is connecting nothing is counted, since it gives that up by itself.
 */
const CONNECTS_WITHIN_MS = 20_000;

export const ManualFlow = ({
  account,
  logo,
  now,
  openingSettings,
  openTab,
  panels,
  problems,
  shown,
}: {
  readonly account: ManualAccount;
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
  const [busy, setBusy] = useState(false);
  // When a check asked for here was not made.
  const [missed, setMissed] = useState<number>();
  const [open, setOpen] = useState<Open>();
  const [menu, setMenu] = useState<AccountMenuEntry>();
  const presses = usePresses();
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
    setBusy(true);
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
    setBusy(false);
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
            message: "The sign-in couldn't be started. Try again in a moment.",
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
  const closeMenu = () => {
    setMenu(undefined);
  };
  return (
    <>
      <FlowRow
        accounts={[listed]}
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
          onOpenAgain:
            busy || !actions.includes("sign_in") ? undefined : signIn,
          saving: busy || !actions.includes("sign_in"),
        }}
        flow={flow}
        logo={logo}
        now={now}
        onAdd={() => {
          // Its one account is all it has: the button is off.
        }}
        onFix={({ status }) => {
          if (status.fix?.does === "sign-in") {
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
        {/* That page has nothing for another worker's either. */}
        {panels !== undefined && account.owner === undefined && (
          <div>
            <Button
              aria-label={`Open settings for ${server}`}
              disabled={busy}
              onClick={() => {
                openingSettings();
                panels.open({
                  context: { server },
                  pageId: "mcp-client-servers",
                });
              }}
              size="sm"
              variant="outline"
            >
              Open settings
            </Button>
          </div>
        )}
        {flow === undefined && problems.renderError(server)}
      </FlowRow>
      {menu !== undefined && (
        <AccountMenu
          called={openly(server)}
          entry={menu}
          from={service.name}
          limits={noLimits(server)}
          logo={logo}
          onClose={closeMenu}
          onRename={() => "Its name is changed in its settings."}
          removal={{
            onRemove: () => {
              void run(async () => {
                await manage({ action: "sign_out", revision });
              });
            },
            says: () =>
              `This signs ${server} out, and ends a sign-in that is still open. It stays set up on this console's MCP page.`,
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
