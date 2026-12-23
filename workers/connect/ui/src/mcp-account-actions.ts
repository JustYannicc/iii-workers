// What the buttons of an MCP server's row do: connecting an account under a label nobody is asked
// for, signing in again and out, Rename and Remove. Each click runs alone, and what it did or why
// it did not is kept for the row to say.
import type { useConfirm } from "@iii-dev/console-ui";
import { useAtomSet } from "iii-effect-ui/react";
import { useState } from "react";

import { serverName } from "../../src/mcp-names.ts";
import { GENERIC, SaidHere } from "./failure-words.ts";
import type { McpAccountActions } from "./mcp-account-line.tsx";
import { calledAt, openInTab, titleOf, unfinished } from "./mcp-accounts.ts";
import type { McpAccountRow, McpServiceShown } from "./mcp-accounts.ts";
import type { Opener } from "./sign-in-tab.ts";
import type { McpStart } from "./state.ts";
import {
  connectMcpAccount,
  removeMcpAccount,
  renameMcpAccount,
  resumeMcpAccount,
  signInMcpAccount,
  signOutMcpAccount,
  waitState,
} from "./state.ts";
import type { Mutable } from "./suites.ts";

/** What a click did, or why it did not, said under the accounts. */
export interface Said {
  readonly failed: boolean;
  readonly text: string;
}

/**
 * The tab a click opens, inside the click itself so no popup blocker stops it: the page passes the
 * real window; tests a stand-in.
 */
export type OpenTab = () => Opener;

/** How the page asks once before a removal: the console's confirm. */
export type Confirm = ReturnType<typeof useConfirm>["confirm"];

/** Starts an account's sign-in: its address, and the label it got when connect picked another. */
type Ask = (asked: McpStart) => Promise<{
  readonly attempt: string;
  readonly authorize_url: string;
  readonly label?: string;
}>;

export const useMcpActions = ({
  accounts,
  checking,
  confirm,
  onStart,
  openTab,
  service: { id, name },
}: {
  accounts: readonly McpAccountRow[];
  /** Whether the list is being read now. */
  checking: boolean;
  confirm: Confirm;
  onStart: (() => () => void) | undefined;
  openTab: OpenTab;
  service: McpServiceShown;
}) => {
  const add = useAtomSet(connectMcpAccount(id), { mode: "promise" });
  const resume = useAtomSet(resumeMcpAccount(id), { mode: "promise" });
  const signIn = useAtomSet(signInMcpAccount(id), { mode: "promise" });
  const rename = useAtomSet(renameMcpAccount, { mode: "promise" });
  const signOut = useAtomSet(signOutMcpAccount, { mode: "promise" });
  const remove = useAtomSet(removeMcpAccount, { mode: "promise" });
  const waits = useAtomSet(waitState);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  // An add can leave an account behind even when it fails. Until the list has been read again its
  // label looks free here, and another click would make a second account instead of finishing it.
  const [unread, setUnread] = useState(false);
  if (unread && !busy && !checking) {
    setUnread(false);
  }
  const titled = (label: string) => titleOf(name, accounts, label);
  /** Runs one click, busy meanwhile, what it did or why not said under the accounts. */
  const run = async (step: () => Promise<string | null>) => {
    setBusy(true);
    setSaid(null);
    try {
      const text = await step();
      setSaid(text === null ? null : { failed: false, text });
    } catch (error) {
      // Only the page's own sentences: every refusal reaches here as one (state.ts).
      setSaid({
        failed: true,
        text: error instanceof SaidHere ? error.message : GENERIC,
      });
    }
    setBusy(false);
  };
  /** Opens an account's sign-in in the tab of this click, then waits on the row for how it ends. */
  const signInTo = async (wanted: string, tab: Opener, ask: Ask) => {
    let label = wanted;
    let attempt: string | undefined;
    await openInTab(
      tab,
      async () => {
        const asked: Mutable<McpStart> = { label, service: id };
        if (tab.console !== undefined) {
          asked.console = tab.console;
        }
        const started = await ask(asked);
        ({ attempt } = started);
        label = started.label ?? wanted;
        return started.authorize_url;
      },
      onStart
    );
    if (attempt !== undefined) {
      const server = serverName(id, label);
      waits({
        entry: {
          account: label,
          attempt,
          mcp: {
            connected: accounts.some(
              (account) =>
                account.server === server && account.state === "connected"
            ),
            server,
          },
          name,
          suite: id,
        },
        type: "start",
      });
    }
  };
  const start = (label: string, ask: Ask) => {
    const tab = openTab();
    void run(async () => {
      await signInTo(label, tab, ask);
      return null;
    });
  };
  const removeAfterAsking = async ({ label }: McpAccountRow) => {
    const title = titled(label);
    const sure = await confirm({
      confirmLabel: "Remove",
      description: `This signs the account out and removes it here. ${name} may still list the app as allowed. You can remove it there.`,
      title: `Remove ${calledAt(name, title)}?`,
      tone: "danger",
    });
    if (sure) {
      await run(async () => {
        await remove({ label, service: id });
        return `Removed ${title}.`;
      });
    }
  };
  const actions: McpAccountActions = {
    remove: (account) => {
      void removeAfterAsking(account);
    },
    rename: ({ label }, title) => {
      void run(async () => {
        await rename({ label, service: id, title });
        return `The account is now called ${title}.`;
      });
    },
    // One whose adding stopped halfway is finished first, under the label it has.
    signIn: (account) => {
      start(account.label, unfinished(account) ? resume : signIn);
    },
    signOut: ({ label }) => {
      const title = titled(label);
      void run(async () => {
        await signOut({ label, service: id });
        return `Signed out of ${title}.`;
      });
    },
  };
  return {
    actions,
    /** Whether the list is still to show what the last add left. */
    adding: unread,
    busy,
    /** Connects a new account under this label, or the next one nothing has. */
    connect: (label: string, taken: readonly string[]) => {
      setUnread(true);
      start(label, async (asked) => await add({ ...asked, taken }));
    },
    run,
    said,
    stopWaiting: () => {
      waits({ suite: id, type: "stop" });
    },
  };
};
