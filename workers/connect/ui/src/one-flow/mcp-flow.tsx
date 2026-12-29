// The row of a server whose accounts mcp-client keeps for connect: its accounts as the list has them,
// its dialog (mcp-sign-in.ts) and its accounts' menu (mcp-menu.tsx). Nobody is asked for a label: the
// page picks the first free one.
import { useAtomRefresh, useBroadcasting } from "iii-effect-ui/react";
import { useState } from "react";
import type { ReactNode } from "react";

import { finishedSignIn } from "../mcp-accounts.ts";
import type { McpServiceShown } from "../mcp-accounts.ts";
import type { OpenTab } from "../sign-in-tab.ts";
import { mcpAccountRows } from "../state.ts";
import type { Waiting } from "../waiting.ts";
import { Said } from "./app-form.tsx";
import { FlowRow, WaitingBeside } from "./flow-row.tsx";
import { mcpAccountsFrom, mcpServiceFrom, unreadMcp } from "./from-mcp.ts";
import { McpMenu } from "./mcp-menu.tsx";
import { useCalls, useMcpDialog } from "./mcp-sign-in.ts";
import type { OnStart } from "./mcp-sign-in.ts";
import type { AccountMenuEntry } from "./menu-dialog.tsx";

/** By account, when a check asked for here was not made. */
type Missed = Readonly<Record<string, number>>;

const withMissed = (before: Missed, server: string, asked: boolean): Missed =>
  Object.fromEntries([
    ...Object.entries(before).filter(([each]) => each !== server),
    ...(asked ? [] : [[server, Date.now()] as const]),
  ]);

/** An account's menu dialog, opened. */
interface Menu {
  readonly account: string;
  readonly entry: AccountMenuEntry;
}

/**
 * Whether the answer to a sign-in that just ended is still on its way: from the wait's end until
 * the list has been read again. An ordinary read of the list changes nothing on the row.
 */
const useSettling = (wait: Waiting | undefined, reading: boolean) => {
  const [last, setLast] = useState(wait);
  const [ended, setEnded] = useState<Waiting>();
  if (wait !== last) {
    setLast(wait);
    setEnded(wait === undefined ? last : undefined);
  } else if (ended !== undefined && !reading) {
    setEnded(undefined);
  }
  return reading ? ended : undefined;
};

export interface McpFlowProps {
  /** Whether the list its service comes from is not this visit's yet. */
  readonly locked?: boolean;
  readonly logo: ReactNode;
  /** Whether no read of the list ended yet, one that failed included. */
  readonly neverRead?: boolean;
  readonly now: number;
  readonly onStart?: OnStart;
  readonly openTab: OpenTab;
  /** How the last sign-in ended, when it did not connect. */
  readonly problem?: string | undefined;
  /** Whether the list is being read now. */
  readonly reading?: boolean;
  readonly service: McpServiceShown;
  /** The sign-in the service waits for. */
  readonly wait?: Waiting | undefined;
}

/** The sign-in still open: none once the list has its account connected. */
const stillWaits = ({ row }: McpServiceShown, wait: Waiting | undefined) =>
  row?.accounts.some((each) => finishedSignIn(wait?.mcp, each)) === true
    ? undefined
    : wait;

export const McpFlow = ({
  locked = false,
  logo,
  neverRead,
  now,
  onStart,
  openTab,
  problem,
  reading = false,
  service: shown,
  wait,
}: McpFlowProps) => {
  const { id, row } = shown;
  const readAgain = useAtomRefresh(mcpAccountRows);
  const [menu, setMenu] = useState<Menu>();
  const [missed, setMissed] = useState<Missed>({});
  const calls = useCalls(id, reading);
  const settling = useSettling(wait, reading);
  const waitsFor = stillWaits(shown, wait);
  const service = mcpServiceFrom(shown, reading, neverRead);
  const accounts = mcpAccountsFrom(shown, {
    busy: calls.busy,
    live: useBroadcasting(),
    missed,
    now,
    settling: settling?.mcp?.server,
    waiting: waitsFor?.mcp?.server,
  });
  const settles = settling !== undefined;
  const { begin, flow, own, props, stopWaiting } = useMcpDialog({
    accounts,
    calls,
    problem,
    onStart,
    openTab,
    service,
    settles,
    shown,
    wait,
    waitsFor: waitsFor?.mcp?.server,
  });
  return (
    <>
      <FlowRow
        accounts={[...unreadMcp(shown, neverRead), ...accounts]}
        busy={calls.pending || settles || (row === undefined && reading)}
        dialog={{
          ...props,
          // The first tab still waits when another did not open: both are said.
          about: flow?.step.at === "waiting" && <Said said={calls.said} />,
        }}
        checkOf={({ id: server }) => {
          const label = row?.accounts.find(
            (each) => each.server === server
          )?.label;
          return label === undefined
            ? undefined
            : {
                mcp: { label, service: id },
                onAsked: (asked) => {
                  setMissed((before) => withMissed(before, server, asked));
                },
              };
        }}
        flow={flow}
        locked={locked}
        logo={logo}
        now={now}
        onAdd={() => {
          begin();
        }}
        onFix={({ id: account, status }) => {
          if (status.fix?.does === "sign-in") {
            begin(account);
          } else if (status.fix?.does === "remove") {
            calls.forget();
            setMenu({ account, entry: "remove" });
          } else {
            readAgain();
          }
        }}
        onMenu={({ id: account }, entry) => {
          if (entry === "again") {
            begin(account);
          } else if (entry !== "app" && entry !== "default") {
            calls.forget();
            setMenu({ account, entry });
          }
        }}
        own={own}
        service={service}
      >
        {flow === undefined && waitsFor !== undefined && (
          <WaitingBeside onCancel={stopWaiting} service={service} />
        )}
        {flow === undefined && menu === undefined && (
          <Said said={calls.said ?? problem} />
        )}
      </FlowRow>
      {menu !== undefined && (
        <McpMenu
          account={accounts.find((each) => each.id === menu.account)}
          calls={calls}
          entry={menu.entry}
          logo={logo}
          onClose={() => {
            setMenu(undefined);
          }}
          service={service}
          shown={shown}
        />
      )}
    </>
  );
};
