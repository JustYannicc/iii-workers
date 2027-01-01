// An addition can answer with a sign-in. Only a second press, on its own host, opens a tab.
import { Button } from "console-blocks/ui/button";
import { useAtom } from "iii-effect-ui/react";
import { useEffect, useState } from "react";

import { NOT_FINISHED, SaidHere } from "../failure-words.ts";
import { CONNECTS_WITHIN_MS, openInTab } from "../mcp-accounts.ts";
import type { ManualAccount } from "../mcp-accounts.ts";
import { FAILED_START, signInSite } from "../mcp-server-words.ts";
import type { OpenTab } from "../sign-in-tab.ts";
import { serverTabOpened } from "../state.ts";
import type { ServerAdded } from "../state.ts";
import { Checking, WaitingStep } from "./waiting-step.tsx";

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
  const checking =
    waiting && account?.pending === false && account.state !== "connecting";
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
  const url = signInSite(added.authorize_url);
  if (url === undefined) {
    return <p role="alert">{FAILED_START}</p>;
  }
  if (account?.state === "connected" && !account.pending) {
    return account.proof === "proved" ? (
      <output>Connected</output>
    ) : (
      <Checking />
    );
  }
  if (checking && over) {
    return <p role="alert">{NOT_FINISHED}</p>;
  }
  if (waiting && account?.pending === false) {
    return <Checking />;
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
