// An MCP server whose accounts mcp-client keeps, as one service on the page, laid out as every other
// row: Connect at its right, its accounts under it with their status, and Add another below them.
// Nobody is asked for a name: the page picks the label, and Rename gives the account the name it
// shows. A sign-in opens in a new tab, inside the click, and is waited for here, as is how it ended.
// Only connect's own functions.
import { ConnectionRow } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import { useAtomValue } from "iii-effect-ui/react";
import { ExternalLink, Plus } from "lucide-react";
import { useState } from "react";

import { ConnectionLogo } from "./connection-logo.tsx";
import { QUIET } from "./look.ts";
import { useMcpActions } from "./mcp-account-actions.ts";
import type { Confirm, OpenTab, Said } from "./mcp-account-actions.ts";
import { McpAccountLine } from "./mcp-account-line.tsx";
import {
  accountLook,
  CANT_CHECK,
  connectable,
  finishedSignIn,
  freeLabel,
  notHereYet,
  serviceLook,
  titleOf,
  waitedFor,
  waitingFor,
} from "./mcp-accounts.ts";
import type { McpAccountRow, McpRow, McpServiceShown } from "./mcp-accounts.ts";
import { AgentAccess } from "./mcp-grants-view.tsx";
import { mcpUnconfirmed } from "./state.ts";
import type { Waiting } from "./waiting.ts";

/** The sign-in the row waits for, in a tab of its own. */
const SignInWait = ({
  name,
  onStop,
  who,
}: {
  name: string;
  onStop: () => void;
  who: string | undefined;
}) => (
  <div className="bg-muted flex flex-wrap items-center gap-2 rounded-lg px-3 py-2 text-sm">
    <span className="min-w-0 flex-1 basis-48">
      {who === undefined
        ? "Finish the sign-in in its tab."
        : `Finish signing in to ${who} in the new tab.`}
    </span>
    <Button
      aria-label={`Stop waiting for the ${name} sign-in`}
      onClick={onStop}
      size="sm"
      variant="outline"
    >
      Stop waiting
    </Button>
  </div>
);

/**
 * Whether the answer to a sign-in that just ended is still on its way: from the wait's end until
 * the list has been read again. An ordinary read of the list changes nothing on the row.
 */
const useSettling = (wait: Waiting | undefined, checking: boolean) => {
  const [last, setLast] = useState(wait);
  const [ended, setEnded] = useState<Waiting>();
  if (wait !== last) {
    setLast(wait);
    setEnded(wait === undefined ? last : undefined);
  } else if (ended !== undefined && !checking) {
    setEnded(undefined);
  }
  return checking ? ended : undefined;
};

/** What the row says under its name: why it can't connect now, or what to do first. */
const rowWords = (
  { name, notYet }: McpServiceShown,
  row: McpRow | undefined,
  now: { readonly checking: boolean; readonly waiting: boolean }
): string | null => {
  if (notYet !== undefined) {
    return notYet;
  }
  if (row === undefined) {
    return now.checking ? null : CANT_CHECK;
  }
  const blocked = waitingFor(name, row);
  return blocked === null &&
    row.accounts.length === 0 &&
    !now.waiting &&
    !now.checking
    ? "No account connected yet. Connect one so iii can use it."
    : blocked;
};

/** What the last click did, or why it did not. */
const SaidLine = ({ said }: { said: Said | null }) => {
  if (said === null) {
    return null;
  }
  return said.failed ? (
    <p className="text-destructive text-sm" role="alert">
      {said.text}
    </p>
  ) : (
    <output className={QUIET}>{said.text}</output>
  );
};

/** What the row is waiting for: a sign-in in its tab, or the answer after one. */
const nowOf = (
  wait: Waiting | undefined,
  settling: Waiting | undefined,
  accounts: readonly McpAccountRow[]
) => ({
  settles: settling?.mcp?.server,
  waited: accounts.some((account) => finishedSignIn(wait?.mcp, account))
    ? undefined
    : wait,
});

export const McpAccountsCard = ({
  checking = false,
  service,
  row,
  openTab,
  onStart,
  confirm,
  problem,
  wait,
}: {
  /** Whether the list is being read now. */
  checking?: boolean;
  service: McpServiceShown;
  row: McpRow | undefined;
  openTab: OpenTab;
  onStart?: () => () => void;
  confirm: Confirm;
  /** How the last sign-in ended, when it did not connect. */
  problem?: string | undefined;
  /** The sign-in the row waits for. */
  wait?: Waiting | undefined;
}) => {
  const { id, name, notYet } = service;
  const settling = useSettling(wait, checking);
  const accounts = row?.accounts ?? [];
  const { actions, adding, busy, connect, run, said, stopWaiting } =
    useMcpActions({
      accounts,
      checking,
      confirm,
      onStart,
      openTab,
      service,
    });
  const canSignIn =
    notYet === undefined && row !== undefined && connectable(row);
  const { settles, waited } = nowOf(wait, settling, accounts);
  const now = {
    checking: settling !== undefined || (row === undefined && checking),
    waiting: waited !== undefined,
  };
  const { label = "", status } = serviceLook({ notYet, row }, now);
  const taken = [
    ...accounts.map((account) => account.label),
    ...(service.taken ?? []),
  ];
  const free = freeLabel(id, taken);
  // By the account itself, never by the sentence, which two accounts may share.
  const unconfirmed = useAtomValue(mcpUnconfirmed)[id];
  const ended = accounts.some(
    ({ server, state }) => server === unconfirmed && state === "connected"
  )
    ? undefined
    : problem;
  /** Connect, or Add another: no button that cannot work, and an inert one while unchecked. */
  const adds = (first: boolean) =>
    notYet !== undefined || notHereYet(row) || free === null ? null : (
      <Button
        disabled={!canSignIn || busy || adding || now.checking}
        onClick={() => {
          connect(free, taken);
        }}
        size="sm"
        variant={first ? "default" : "outline"}
      >
        {first ? (
          <ExternalLink aria-hidden data-icon="inline-start" />
        ) : (
          <Plus aria-hidden data-icon="inline-start" />
        )}
        {first ? `Connect ${name}` : `Add another ${name} account`}
      </Button>
    );
  return (
    <>
      <ConnectionRow
        actions={accounts.length === 0 && adds(true)}
        className="pt-4 pb-3"
        logo={
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
            <ConnectionLogo
              declared={service.logo}
              decorative
              name={service.name}
              service={service.id}
              size={24}
            />
          </span>
        }
        name={<h3 className="inline text-sm font-medium">{name}</h3>}
        status={status}
        statusLabel={label}
        description={rowWords(service, row, now)}
      />
      <div className="flex flex-col gap-2 pb-4 empty:hidden @md:pl-13">
        {waited !== undefined && (
          <SignInWait
            name={name}
            onStop={stopWaiting}
            who={waitedFor(service, accounts, waited.mcp)}
          />
        )}
        {accounts.length > 0 && (
          <ul className="flex flex-col divide-y rounded-lg border">
            {accounts.map((account) => (
              <McpAccountLine
                accounts={accounts}
                actions={actions}
                busy={busy}
                canChange={row?.mcp_client === "ready"}
                canSignIn={canSignIn}
                key={account.server}
                look={accountLook(account, {
                  checking: settles === account.server,
                  waiting: waited?.mcp?.server === account.server,
                })}
                name={name}
                row={account}
                title={titleOf(name, accounts, account.label)}
              >
                {id === "cloudflare" && (
                  <AgentAccess
                    row={account}
                    title={titleOf(name, accounts, account.label)}
                    busy={busy}
                    canGrant={
                      canSignIn &&
                      account.by === "connect" &&
                      account.state === "connected" &&
                      !account.removal_incomplete
                    }
                    confirm={confirm}
                    run={run}
                  />
                )}
              </McpAccountLine>
            ))}
          </ul>
        )}
        {accounts.length > 0 && <div>{adds(false)}</div>}
        {ended !== undefined && (
          <p className="text-destructive text-sm" role="alert">
            {ended}
          </p>
        )}
        <SaidLine said={said} />
      </div>
    </>
  );
};
