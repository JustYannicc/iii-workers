/* oxlint-disable complexity -- the shell wires the independent console controls and view states. */
import {
  LiveRegion,
  PageHeader,
  PageMain,
  PageShell,
  Skeleton,
} from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import { errorMessage } from "@iii-dev/console-ui/format";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import {
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
} from "iii-effect-ui/react";
import { Boxes } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import type { ReactNode } from "react";

import { AccountsSection } from "./accounts-view.tsx";
import { BalanceSection } from "./balance-view.tsx";
import { errorText } from "./error-text.ts";
import { bringIntoView, useAnnouncer } from "./focus.ts";
import type { Announce } from "./focus.ts";
import { providerName } from "./format.ts";
import { Freshness } from "./freshness.tsx";
import { PersonalBars } from "./pool/live-bars.tsx";
import { SummaryOverview } from "./pool/summary-view.tsx";
import { visibleAccounts } from "./pool/visible-accounts.ts";
import { AddAccount } from "./sign-in-panel.tsx";
import { signedInDetail } from "./signed-in.ts";
import * as State from "./state.ts";
import { WeeksPanel } from "./team/claude-weeks.tsx";
import { ForecastPanel } from "./team/forecast-panel.tsx";
import { GaugePanel } from "./team/gauge-panel.tsx";
import { HealthPanel } from "./team/health-panel.tsx";
import { TeamLimits } from "./team/live-limits.tsx";
import { pageFor, teamPanelsFor } from "./team/mount.ts";
import { OperatorPage } from "./team/page.tsx";
import { PlanningPanel } from "./team/planning-status.tsx";
import { PoolStatus } from "./team/pool-status.tsx";
import { ToolsPanel } from "./team/tools-panel.tsx";
import { UsagePanel } from "./team/usage-panel.tsx";
import type { AccountList, BalanceExplain, SignInProvider } from "./types.ts";
import { weeklyReservePercent } from "./verdict.ts";
import { dateText } from "./when.ts";

const readError = <A, E>(result: AsyncResult.AsyncResult<A, E>) =>
  AsyncResult.isFailure(result)
    ? errorText(errorMessage(failureOf(result)))
    : null;

const Body = ({
  data,
  error,
  balance,
  now,
  announce,
  onSignIn,
}: {
  data: AccountList | null;
  error: string | null;
  balance: { data: BalanceExplain | null; error: string | null };
  now: number;
  announce: Announce;
  onSignIn: (provider: SignInProvider) => void;
}): ReactNode => {
  const accounts = useMemo(() => data?.accounts ?? [], [data]);
  if (data === null && error !== null) {
    return null;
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
  return (
    <div className="gateway-ui-sections">
      {accounts.length > 0 && (
        <BalanceSection
          accounts={accounts}
          error={balance.error}
          explain={balance.data}
          now={now}
          when={dateText}
        />
      )}
      {accounts.length > 0 && (
        <AccountsSection
          accounts={accounts}
          announce={announce}
          now={now}
          onSignIn={onSignIn}
          when={dateText}
        />
      )}
    </div>
  );
};

const historyHasRows = (
  at: string | null | undefined,
  rows: number | undefined
) => (at !== undefined && at !== null) || (rows !== undefined && rows > 0);

const PersonalPage = ({ onRequestClose }: PageRenderProps) => {
  const list = useAtomValue(visibleAccounts);
  const data = AsyncResult.getOrElse(list, () => null);
  const handleRefresh = useAtomRefresh(State.accounts);
  const error = readError(list);
  const balance = useAtomValue(State.balance);
  const usage = useAtomValue(State.usage);
  const handleRefreshUsage = useAtomSet(State.retryUsage);
  const [range, onRange] = useAtom(State.range);
  const [by, onBy] = useAtom(State.breakdown);
  const [metric, onMetric] = useAtom(State.metric);
  const [showIncidents, setShowIncidents] = useAtom(State.showIncidents);
  const root = useRef<HTMLDivElement>(null);
  const openLab = useCallback((lab: string) => {
    bringIntoView(
      root.current?.querySelector<HTMLElement>(
        `[data-lab-heading="${CSS.escape(lab)}"]`
      ) ?? null
    );
  }, []);
  const settled = AsyncResult.isSuccess(list) ? "current" : "failed";
  const accountRead = list.waiting ? "refreshing" : settled;
  const accountsCurrent = accountRead === "current";
  const view = useMemo(
    () =>
      data === null
        ? undefined
        : ({
            accountRead,
            accounts: data.accounts,
            weeklyReservePercent: data.weeklyReservePercent,
            speeds: data.speeds,
            learningSpeed: data.learningSpeed,
            providers: [
              ...new Set(data.accounts.map((account) => account.kind)),
            ].map((id) => ({ id, name: providerName(id) })),
          } as const),
    [accountRead, data]
  );
  const history = usage.state?.summary;
  const historyProviders = history?.ok === true ? history.value.daily : [];
  const providers = [
    ...new Set([
      ...(view?.providers.map((provider) => provider.id) ?? []),
      ...historyProviders.flatMap((group) => group.provider ?? []),
    ]),
  ].map((id) => ({ id, name: providerName(id) }));
  const status = usage.state?.status;
  const historyRows = status?.ok === true ? status.value.rows : undefined;
  const hasRecordedHistory = historyHasRows(
    history?.ok === true ? history.value.retainedFirstAt : null,
    historyRows
  );
  const openAdd = useCallback(() => {
    bringIntoView(
      root.current?.querySelector<HTMLElement>("#gateway-add-heading") ?? null
    );
  }, []);
  const signIn = useAtomValue(State.signIn);
  const now = useAtomValue(State.now);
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
      <PageHeader icon={<Boxes />} onClose={onRequestClose} title="Models" />
      <PageMain className="gateway-ui-main">
        <div className="gateway-ui-content" ref={root}>
          {(data !== null || error !== null) && (
            <Freshness
              failed={error !== null}
              now={now}
              observedAt={data?.observedAt ?? null}
              error={data === null ? error : null}
              onRetry={handleRefresh}
              updating={list.waiting}
            />
          )}
          <SummaryOverview
            live={<PersonalBars reserve={weeklyReservePercent(view ?? {})} />}
            accountsCurrent={accountsCurrent}
            state={usage.state}
            controls={{ range, by, metric, onRange, onBy, onMetric }}
            shownBy={usage.shownBy}
            updating={usage.updating && usage.state !== undefined}
            view={view}
            providers={providers}
            now={now}
            onRetry={() => {
              handleRefreshUsage(undefined);
            }}
            onHistory={() => {
              setShowIncidents((open) => !open);
            }}
            onOpenLab={openLab}
            noHistory={historyRows === 0 && !hasRecordedHistory}
            onOpenAdd={openAdd}
            readError={
              (history?.ok === false ? history.message : null) ??
              (status?.ok === false ? status.message : null)
            }
            showIncidents={showIncidents}
          />
          <section
            className="gateway-ui-management"
            aria-label="Account management"
          >
            <Body
              announce={announce}
              balance={{
                data: AsyncResult.getOrElse(balance, () => null),
                error: readError(balance),
              }}
              data={data}
              error={error}
              now={now}
              onSignIn={startSignIn}
            />
            <AddAccount
              announce={announce}
              doneDetail={doneDetail}
              onStart={startSignIn}
              opener={opener}
              signIn={signIn}
            />
          </section>
        </div>
      </PageMain>
      <LiveRegion announcement={announcement} />
    </PageShell>
  );
};

// The personal page mounts history and account queries immediately. Keep
// them unmounted until the gateway explicitly selects that page.
export const GatewayPage = (props: PageRenderProps) => {
  const mode = useAtomValue(State.mode);
  const refresh = useAtomRefresh(State.mode);
  const page = pageFor(mode);
  if (page === "personal") {
    return <PersonalPage {...props} />;
  }
  return (
    <PageShell className="gateway-ui-shell">
      <PageHeader
        icon={<Boxes />}
        onClose={props.onRequestClose}
        title="Models"
      />
      <PageMain className="gateway-ui-main">
        <div className="gateway-ui-content">
          {page === "team" ? (
            <>
              {teamPanelsFor(page).includes("pool") && <PoolStatus />}
              {teamPanelsFor(page).includes("planning") && <PlanningPanel />}
              {teamPanelsFor(page).includes("limits") && <TeamLimits />}
              {teamPanelsFor(page).includes("gauges") && <GaugePanel />}
              {teamPanelsFor(page).includes("health") && <HealthPanel />}
              {teamPanelsFor(page).includes("weeks") && <WeeksPanel />}
              {teamPanelsFor(page).includes("usage") && <UsagePanel />}
              {teamPanelsFor(page).includes("tools") && <ToolsPanel />}
              {teamPanelsFor(page).includes("forecast") && <ForecastPanel />}
              <OperatorPage />
            </>
          ) : (
            <Freshness
              failed={AsyncResult.isFailure(mode)}
              now={0}
              observedAt={null}
              error="Couldn’t check the gateway mode."
              updating={mode.waiting}
              onRetry={refresh}
            />
          )}
        </div>
      </PageMain>
    </PageShell>
  );
};
