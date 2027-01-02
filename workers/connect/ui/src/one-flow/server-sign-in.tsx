// An addition can answer with a sign-in. Only a second press, on its own host, opens a tab.
import { Button } from "console-blocks/ui/button";
import { useAtom, useAtomValue } from "iii-effect-ui/react";
import { useEffect, useState } from "react";

import { NOT_FINISHED, SaidHere } from "../failure-words.ts";
import { CONNECTS_WITHIN_MS, openInTab } from "../mcp-accounts.ts";
import type { ManualAccount } from "../mcp-accounts.ts";
import { serverChanges, serverTabOpened } from "../mcp-server-state.ts";
import type { ServerAdded } from "../mcp-server-state.ts";
import { FAILED_START, signInSite } from "../mcp-server-words.ts";
import type { OpenTab } from "../sign-in-tab.ts";
import { manualAccountFrom } from "./from-mcp.ts";
import { endedAs } from "./to-connect.ts";
import { Checking, WaitingStep } from "./waiting-step.tsx";

const Ended = ({
  account,
  over,
}: {
  account: ManualAccount | undefined;
  over: boolean;
}) => {
  if (account?.added_here !== true || account.pending) {
    return <p role="alert">{NOT_FINISHED}</p>;
  }
  const result = endedAs(account.server, manualAccountFrom(account));
  if (result.type === "connected") {
    return <output>Connected</output>;
  }
  if (result.type === "stopped" || result.type === "kept") {
    return <p role="alert">{result.said ?? NOT_FINISHED}</p>;
  }
  return over ? <p role="alert">{NOT_FINISHED}</p> : <Checking />;
};

export const ServerSignIn = ({
  account,
  added,
  locked,
  openTab,
}: {
  readonly account: ManualAccount | undefined;
  readonly added: Extract<ServerAdded, { next: "sign_in" }>;
  readonly locked: boolean;
  readonly openTab: OpenTab;
}) => {
  const [waiting, setWaiting] = useAtom(serverTabOpened(added.attempt));
  const [problem, setProblem] = useState<string>();
  const [over, setOver] = useState(false);
  const link = useAtomValue(serverChanges).get(`pending/${added.server}`)?.link;
  const current = link?.attempt === added.attempt ? link : undefined;
  const checking = current === undefined && account?.pending === false;
  useEffect(() => {
    if (!checking) {
      return;
    }
    const timer = setTimeout(() => {
      setOver(true);
    }, CONNECTS_WITHIN_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [checking]);
  if (current === undefined) {
    return <Ended account={account} over={over} />;
  }
  const url = signInSite(current.authorize_url);
  if (url === undefined) {
    return <p role="alert">{FAILED_START}</p>;
  }
  const visit = async () => {
    try {
      await openInTab(openTab(), async () => await Promise.resolve(url.href));
      setWaiting(true);
    } catch (error) {
      setProblem(error instanceof SaidHere ? error.message : FAILED_START);
    }
  };
  const service = {
    id: added.server,
    kind: "website",
    name: url.host,
  } as const;
  return (
    <>
      {waiting && <WaitingStep code={undefined} service={service} />}
      {problem !== undefined && <p role="alert">{problem}</p>}
      <Button
        className="h-auto min-h-9 max-w-full wrap-anywhere whitespace-normal"
        disabled={locked}
        onClick={() => {
          setProblem(undefined);
          void visit();
        }}
      >
        {waiting ? "Open again" : `Sign in at ${url.host}`}
      </Button>
    </>
  );
};
