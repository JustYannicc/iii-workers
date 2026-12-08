// The "Models" page: the accounts behind the model front door. Reads gateway::accounts::list,
// re-reads it whenever one of the gateway's account writes runs (in this tab or any other), and
// draws the sections top to bottom: capacity per lab, the accounts, adding one.
import {
  Button,
  EmptyState,
  LiveRegion,
  PageHeader,
  PageMain,
  PageShell,
  Skeleton,
  StatusPanel,
} from "@iii-dev/console-ui";
import type { Host, PageRenderProps } from "@iii-dev/console-ui";
import { useWorkerLive } from "@iii-dev/console-ui/hooks";
import { Boxes, KeyRound } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";

import { AccountsSection } from "./accounts-view.tsx";
import { gatewayApi, LIST_CHANGES } from "./api.ts";
import type { GatewayApi } from "./api.ts";
import { EnoughAccounts } from "./enough-view.tsx";
import { enoughRows } from "./enough.ts";
import { bringIntoView, useAnnouncer } from "./focus.ts";
import type { Announce } from "./focus.ts";
import { whenText } from "./format.ts";
import { Freshness } from "./freshness.tsx";
import { AddAccount } from "./sign-in-panel.tsx";
import { signedInDetail } from "./signed-in.ts";
import type { AccountList, SignInProvider } from "./types.ts";
import { useSignIn } from "./use-sign-in.ts";

/** The clock "N min ago" and pauses are measured against, ticking every `everyMs`. */
const useNow = (everyMs: number) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, everyMs);
    return () => {
      clearInterval(timer);
    };
  }, [everyMs]);
  return now;
};

const when = (at: string) => whenText(at);

const Body = ({
  data,
  error,
  api,
  now,
  refresh,
  reading,
  announce,
  onSignIn,
}: {
  data: AccountList | null;
  error: string | null;
  api: GatewayApi;
  now: number;
  refresh: () => void;
  reading: boolean;
  announce: Announce;
  onSignIn: (provider: SignInProvider) => void;
}): ReactNode => {
  const root = useRef<HTMLDivElement | null>(null);
  const accounts = useMemo(() => data?.accounts ?? [], [data]);
  const rows = useMemo(() => enoughRows(accounts, now, when), [accounts, now]);
  const openLab = useCallback((lab: string) => {
    bringIntoView(
      root.current?.querySelector<HTMLElement>(
        `[data-lab-heading="${CSS.escape(lab)}"]`
      ) ?? null
    );
  }, []);
  if (data === null && error !== null) {
    return (
      <StatusPanel
        action={
          <Button onClick={refresh} size="sm" variant="secondary">
            Try again
          </Button>
        }
        detail={error}
        headline="Couldn't read the proxy's accounts."
        variant="alert"
      />
    );
  }
  if (data === null) {
    return (
      <div aria-busy="true" className="gateway-ui-loading">
        <Skeleton className="gateway-ui-skeleton-line" />
        <Skeleton className="gateway-ui-skeleton-card" />
        <Skeleton className="gateway-ui-skeleton-card" />
      </div>
    );
  }
  if (accounts.length === 0) {
    return (
      <EmptyState
        description="The proxy holds no accounts yet. Sign in to a subscription below and it serves models through the front door."
        icon={KeyRound}
        title="No accounts yet"
      />
    );
  }
  return (
    <div className="gateway-ui-sections" ref={root}>
      <EnoughAccounts now={now} onOpenLab={openLab} rows={rows} when={when} />
      <AccountsSection
        accounts={accounts}
        announce={announce}
        api={api}
        now={now}
        onSignIn={onSignIn}
        reading={reading}
        refresh={refresh}
        when={when}
      />
    </div>
  );
};

export const GatewayPage = ({
  host,
  onRequestClose,
}: PageRenderProps & { host: Host }) => {
  const api = useMemo(() => gatewayApi(host.iii), [host.iii]);
  const list = useWorkerLive({
    fetch: api.list,
    handlerId: "iii::gateway-ui::accounts",
    iii: host.iii,
    sources: LIST_CHANGES,
  });
  const { data, error, refresh } = list;
  const signIn = useSignIn(api, refresh);
  const now = useNow(30_000);
  const { announce, announcement } = useAnnouncer();
  // What had focus when a sign-in started, to give it back when the panel closes.
  const opener = useRef<HTMLElement | null>(null);
  // The accounts listed when the sign-in started, to tell a new one when the list is re-read.
  const before = useRef<ReadonlySet<string> | null>(null);

  const startSignIn = useCallback(
    (provider: SignInProvider) => {
      opener.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      before.current =
        data === null
          ? null
          : new Set(data.accounts.map((account) => account.index));
      signIn.start(provider);
    },
    [data, signIn]
  );
  const doneDetail = useCallback(
    (provider: SignInProvider) =>
      signedInDetail(provider, before.current, data?.accounts ?? []),
    [data]
  );

  useEffect(() => {
    if (error !== null) {
      announce(`Couldn't read the proxy's accounts: ${error}`, "assertive");
    }
  }, [announce, error]);

  return (
    <PageShell className="gateway-ui-shell">
      <PageHeader
        description="Accounts behind the model front door"
        icon={<Boxes />}
        onClose={onRequestClose}
        title="Models"
      />
      <PageMain className="gateway-ui-main">
        <div className="gateway-ui-content">
          {data !== null && (
            <Freshness
              failed={error !== null}
              now={now}
              observedAt={data.observedAt}
              onRetry={refresh}
              updating={list.loading}
            />
          )}
          <Body
            announce={announce}
            api={api}
            data={data}
            error={error}
            now={now}
            onSignIn={startSignIn}
            reading={list.loading}
            refresh={refresh}
          />
          <AddAccount
            announce={announce}
            doneDetail={doneDetail}
            onStart={startSignIn}
            opener={opener}
            signIn={signIn}
          />
        </div>
      </PageMain>
      <LiveRegion announcement={announcement} />
    </PageShell>
  );
};
