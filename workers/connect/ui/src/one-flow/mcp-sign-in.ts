// The dialog that signs a server's account in, wired to its calls (state.ts). A sign-in opens its tab
// inside the click, and never a second one for the same account: an add that stopped halfway leaves
// its account on the list, and the next press goes on with that one.
import { useAtomSet } from "iii-effect-ui/react";
import { useState } from "react";

import { serverName } from "../../../src/mcp-names.ts";
import { GENERIC, SaidHere } from "../failure-words.ts";
import { freeLabel, openInTab, unfinished } from "../mcp-accounts.ts";
import type { McpServiceShown } from "../mcp-accounts.ts";
import type { OpenTab } from "../sign-in-tab.ts";
import {
  connectMcpAccount,
  mcpWaitOver,
  problems as saidOf,
  resumeMcpAccount,
  signInMcpAccount,
  waitState,
} from "../state.ts";
import type { McpStart } from "../state.ts";
import type { Mutable } from "../suites.ts";
import type { Waiting } from "../waiting.ts";
import { nextFlow, opened } from "./flow.ts";
import type { Flow, Happened } from "./flow.ts";
import { canSignIn, mcpStanding, signedInto, takenLabels } from "./from-mcp.ts";
import { CancelledError, usePresses } from "./press.ts";
import type { Account, Service } from "./service.ts";

/** Tells the list of services that a start is under way, and hands back what ends that. */
export type OnStart = (() => () => void) | undefined;

/** Starts an account's sign-in: its address, and the label it got when connect picked another. */
type Ask = (asked: McpStart) => Promise<{
  readonly attempt: string;
  readonly authorize_url: string;
  readonly label?: string;
}>;

interface Open {
  readonly flow: Flow;
  /** The account that signs in again; none for a new one. */
  readonly own: string | undefined;
  /** The accounts when the sign-in started; none until it did. */
  readonly before?: ReadonlySet<string>;
  /** The account connect made for it. */
  readonly made?: string;
}

/** The calls of the row, one at a time, and why the last one did not go through. */
export const useCalls = (service: string, reading: boolean) => {
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string>();
  // An add can leave an account behind even when it fails. Until the list has been read again its
  // label looks free here, and another press would make a second account instead of finishing it.
  const [unread, setUnread] = useState(false);
  if (unread && !busy && !reading) {
    setUnread(false);
  }
  const setProblems = useAtomSet(saidOf);
  const run = async (step: () => Promise<void>) => {
    setBusy(true);
    setSaid(undefined);
    try {
      await step();
    } catch (error) {
      if (!(error instanceof CancelledError)) {
        // Only the page's own sentences: every refusal reaches here as one (state.ts).
        setSaid(error instanceof SaidHere ? error.message : GENERIC);
      }
    }
    setBusy(false);
  };
  return {
    adding: () => {
      setUnread(true);
    },
    busy,
    /** Takes away what the row says of the last sign-in, once the person has read it. */
    forget: () => {
      setSaid(undefined);
      setProblems((all) =>
        Object.fromEntries(Object.entries(all).filter(([id]) => id !== service))
      );
    },
    pending: busy || unread,
    run,
    said,
  };
};

export type Calls = ReturnType<typeof useCalls>;

/** Opens an account's sign-in in the tab of a press, and has the page wait for how it ends. */
const useOpenSignIn = (
  { id, name, row }: McpServiceShown,
  openTab: OpenTab,
  onStart: OnStart
) => {
  const waits = useAtomSet(waitState);
  const waitOver = useAtomSet(mcpWaitOver);
  const presses = usePresses();
  return {
    drop: presses.drop,
    /** Opens the tab at once; what it answers starts the sign-in and says for which account. */
    take: () => {
      const tab = openTab();
      const wanted = presses.take();
      return async (first: string, ask: Ask): Promise<string | undefined> => {
        let label = first;
        let attempt: string | undefined;
        try {
          await openInTab(
            tab,
            async () => {
              const asked: Mutable<McpStart> = { label, service: id };
              if (tab.console !== undefined) {
                asked.console = tab.console;
              }
              const started = await wanted(ask(asked));
              ({ attempt } = started);
              label = started.label ?? first;
              return started.authorize_url;
            },
            onStart
          );
        } catch (error) {
          // mcp-client keeps one sign-in for an account: this one took the earlier one's place.
          if (attempt !== undefined) {
            waitOver({ label, service: id });
          }
          throw error;
        }
        if (attempt === undefined) {
          return;
        }
        const server = serverName(id, label);
        const connected =
          row?.accounts.some(
            (each) => each.server === server && each.state === "connected"
          ) ?? false;
        waits({
          entry: {
            account: label,
            attempt,
            mcp: { connected, server },
            name,
            suite: id,
          },
          type: "start",
        });
        return server;
      };
    },
  };
};

const idsOf = (accounts: readonly Account[]) =>
  new Set(accounts.map(({ id }) => id));

/**
 * Whether the list could not be read: it says nothing of how a sign-in went since, and is read again
 * by itself. Where connect did answer, that it can't check now, its accounts are unknown and the
 * dialog says so.
 */
const isUnread = ({ row }: McpServiceShown): boolean =>
  row?.mcp_client === "cant_check" &&
  !row.accounts.some(({ state }) => state === "unknown");

/** The dialog that adds an account or signs one in again: its step, and what a press does. */
export const useMcpDialog = ({
  accounts,
  calls,
  onStart,
  openTab,
  problem,
  service,
  settles,
  shown,
  wait,
  waitsFor,
}: {
  readonly accounts: readonly Account[];
  readonly calls: Calls;
  readonly onStart: OnStart;
  readonly openTab: OpenTab;
  /** How the last sign-in ended, when it did not connect. */
  readonly problem: string | undefined;
  readonly service: Service;
  /** Whether the list is being read after a sign-in that ended. */
  readonly settles: boolean;
  readonly shown: McpServiceShown;
  readonly wait: Waiting | undefined;
  /** The account whose sign-in is open. */
  readonly waitsFor: string | undefined;
}) => {
  const { id, name, row } = shown;
  const add = useAtomSet(connectMcpAccount(id), { mode: "promise" });
  const resume = useAtomSet(resumeMcpAccount(id), { mode: "promise" });
  const signIn = useAtomSet(signInMcpAccount(id), { mode: "promise" });
  const waits = useAtomSet(waitState);
  const signIns = useOpenSignIn(shown, openTab, onStart);
  const [open, setOpen] = useState<Open>();
  const target = open?.own ?? open?.made;
  // The account the dialog is on: the one named, or the one an add left on the list.
  const mine =
    open?.before === undefined
      ? target
      : (signedInto({ accounts, before: open.before, target })?.id ?? target);
  const flow =
    open?.before === undefined
      ? open?.flow
      : nextFlow(
          open.flow,
          mcpStanding({
            accounts,
            before: open.before,
            pending: calls.pending || settles || isUnread(shown),
            problem: calls.said ?? problem,
            service: name,
            target,
            waiting:
              calls.busy || (target !== undefined && waitsFor === target),
          })
        );

  const start = (at: Flow) => {
    // What an earlier press left on the list is gone on with, never added beside.
    const own = row?.accounts.find(({ server }) => server === mine);
    const taken = takenLabels(shown);
    const label = own?.label ?? freeLabel(id, taken);
    if (label === null) {
      return;
    }
    const started: Mutable<Open> = {
      before: idsOf(accounts),
      flow: at,
      own: open?.own,
    };
    if (own !== undefined) {
      started.made = own.server;
    }
    setOpen(started);
    const signInTo = signIns.take();
    let ask: Ask = async (asked) => await add({ ...asked, taken });
    if (own === undefined) {
      calls.adding();
    } else {
      ask = unfinished(own) ? resume : signIn;
    }
    void calls.run(async () => {
      const made = await signInTo(label, ask);
      if (made !== undefined) {
        setOpen((now) => (now?.before === undefined ? now : { ...now, made }));
      }
    });
  };
  const stopWaiting = () => {
    waits({ suite: id, type: "stop" });
  };
  return {
    begin: (own?: string) => {
      calls.forget();
      const first = opened(service, []);
      // Its tab is open already: the dialog waits for that one.
      setOpen(
        own !== undefined && waitsFor === own
          ? { before: idsOf(accounts), flow: first, own }
          : { flow: first, own }
      );
    },
    flow,
    own: open?.own,
    props: {
      onClose: () => {
        signIns.drop();
        if (target !== undefined && wait?.mcp?.server === target) {
          stopWaiting();
        }
        // Only what this dialog said: the row still has to say what another sign-in came to.
        if (open?.before !== undefined) {
          calls.forget();
        }
        setOpen(undefined);
      },
      onConnect: () => {
        if (flow !== undefined) {
          start(flow);
        }
      },
      onHappen: (happened: Happened) => {
        if (flow !== undefined) {
          setOpen({ flow: nextFlow(flow, happened), own: mine });
        }
      },
      // Not before connect has answered and the list has the account: a press now could add another.
      onOpenAgain:
        flow === undefined || calls.pending
          ? undefined
          : () => {
              start(flow);
            },
      saving: calls.pending || !canSignIn(shown),
    },
    stopWaiting,
  };
};
