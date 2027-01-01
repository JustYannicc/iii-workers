// Connections shows the installed apps and services by the sign-in they share, with each
// account and its state. Connect, Reconnect and Turn on open connect's published sign-in in iii's
// browser where connect says it can (here.ts), else in a new tab, or a web account's in iii's
// Browser panel, with Continue on its row; the page reads again when connect says an account
// changed, so closing that tab brings the person back here with the result already shown. Every
// service has the one row, dialog and menu of one-flow/. Its state, reads and calls are the atoms in
// state.ts.

import type { PageRenderProps } from "@iii-dev/console-ui";
import {
  BlockMessage,
  BlockStateProvider,
  BlockStateRows,
} from "console-blocks/blocks/block-state";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import { Card, CardContent } from "console-blocks/ui/card";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  confirmPrivate,
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
  useBroadcasting,
} from "iii-effect-ui/react";
import { CircleAlert, Plug, TriangleAlert } from "lucide-react";
import { useCallback, useMemo, useState, useEffect } from "react";
import type { ReactNode } from "react";

import type { mcpAccountsList } from "../../src/contracts.ts";
import {
  appForPage,
  appSend,
  inputSend,
  keyForPage,
  keySend,
} from "./actions.ts";
import type { Give, Start } from "./actions.ts";
import { AddServer, useAddServer } from "./add-server.tsx";
import { inputAloud } from "./ahead-words.ts";
import { useAnnouncement } from "./announcement.ts";
import { useInstallations } from "./app-settings.ts";
import { bothWays, readAll } from "./both-ways.ts";
import { takeReturn } from "./come-back.ts";
import type { ConsoleUi } from "./connect-page.tsx";
import { RowLogo } from "./connection-logo.tsx";
import { askingOf, listedEnds } from "./ends-accounts.ts";
import { OpenExitApp, usePanelReturn } from "./exit-route.tsx";
import {
  NO_READINESS,
  ReadinessContext,
  afterClick,
  goesHere,
  inBrowserOf,
  opensTab,
} from "./here.ts";
import type { SignInWay } from "./here.ts";
import { QUIET, renameInput, unconfirmedAt, whoAloud } from "./look.ts";
import type { Manage } from "./manage.ts";
import type { McpRow } from "./mcp-accounts.ts";
import { useMcpProblems } from "./mcp-problems.tsx";
import { NeedsYou } from "./needs-you.tsx";
import { AccountsAndApps } from "./one-flow/apps-view.tsx";
import type { Entrance } from "./one-flow/entrance.ts";
import { ManualFlow } from "./one-flow/manual-flow.tsx";
import { McpFlow } from "./one-flow/mcp-flow.tsx";
import { StepFlow } from "./one-flow/step-flow.tsx";
import { SuiteFlow } from "./one-flow/suite-flow.tsx";
import { sendsInFlight } from "./one-send.ts";
import { Updating, useIsOld, useReadWhen } from "./outdated.tsx";
import { PaneContext, usePane } from "./pane-visible.ts";
import { useRowDialogs } from "./row-dialogs.ts";
import { RowPresses } from "./row-presses.tsx";
import { catalogue } from "./service-list.ts";
import { keptSort } from "./service-sort.ts";
import { Services } from "./services.tsx";
import { BROWSER_PAGE, openedAhead } from "./sign-in-tab.ts";
import type { Panels } from "./sign-in-tab.ts";
import {
  canSignInHere,
  cancelSignIn,
  webReadiness,
  hereFallback,
  installed,
  listsAreOld,
  checkAgain,
  continueSignIn,
  deleteInput,
  discardSignIn,
  giveInput,
  putAwayInputs,
  openingNow,
  saveUsesHere,
  consentHere,
  linkKeyHere,
  makeDefault,
  mcpAccountRows,
  keyLeft,
  problems as suiteProblems,
  removeHere,
  removingNow,
  renameHere,
  unnameHere,
  pastedOnce,
  serverChanges,
  saveApp,
  removeApp,
  shown,
  snapshot,
  startSignIn,
  vaultAccounts,
  waitState,
} from "./state.ts";
import type { InputGiven, SignInStart } from "./state.ts";
import { useStepRows } from "./step-rows.ts";
import { phases, stepRows } from "./steps-state.ts";
import type { StepRow } from "./steps.ts";
import { SuiteLogo } from "./suite-logo.tsx";
import { retryable } from "./suites.ts";
import type {
  Action,
  InputRow,
  Mutable,
  Snapshot,
  SuiteRow,
} from "./suites.ts";
import { DescriptionRemoval } from "./unserved.tsx";
import type { Waiting, WaitState } from "./waiting.ts";
import type { WebReadiness } from "./web-readiness.ts";

/** After Remove, when something of the account stays or was not done: it stands until the next write. */
const KeyLeft = () => {
  const left = useAtomValue(keyLeft);
  return left === null ? null : (
    <p className="rounded-lg border p-3 text-sm text-pretty" role="note">
      The {left.name} account is removed. {left.words}
    </p>
  );
};

/** A warning over the list, in the kit's tones: connect's own, or a read that failed. */
const Notice = ({
  tone,
  headline,
  detail,
  action,
}: {
  tone: "bad" | "warning";
  headline: string;
  detail: string;
  action?: ReactNode;
}) => (
  <div
    className={
      tone === "bad"
        ? "flex flex-wrap items-start gap-3 rounded-lg border border-red-500/30 bg-red-500/5 p-3 text-red-800 dark:text-red-300"
        : "flex flex-wrap items-start gap-3 rounded-lg border border-orange-500/30 bg-orange-500/5 p-3 text-orange-800 dark:text-orange-300"
    }
    role={tone === "bad" ? "alert" : "status"}
  >
    <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
    <div className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5 text-sm">
      <span className="font-medium">{headline}</span>
      <span className="text-pretty opacity-90">{detail}</span>
    </div>
    {action}
  </div>
);

const TryAgain = ({ onPress }: { onPress: () => void }) => (
  <Button onClick={onPress} size="sm" variant="outline">
    Try again
  </Button>
);

/** Which of the lists the rows come from could not be read again, each with what is shown instead. */
const NotRead = ({
  apps,
  lists,
  now,
  onRetry,
  steps,
}: {
  /** Whether the installed apps could not be read. */
  apps: boolean;
  /** Why the accounts could not be read. */
  lists: string | null;
  now: number;
  /** Reads the accounts again. */
  onRetry: () => void;
  /** That the services of this machine could not be read. */
  steps: string | null;
}) => {
  const listsRead = useReadWhen(snapshot, now);
  const stepsRead = useReadWhen(stepRows, now);
  const appsRead = useReadWhen(installed, now);
  const readSteps = useAtomRefresh(stepRows);
  const readApps = useAtomRefresh(installed);
  return (
    <>
      {lists !== null && (
        <Notice
          action={<TryAgain onPress={onRetry} />}
          detail={listsRead === undefined ? lists : `${lists} ${listsRead}`}
          headline="This may be out of date: the last read failed."
          tone="warning"
        />
      )}
      {steps !== null && (
        <Notice
          action={<TryAgain onPress={readSteps} />}
          detail={
            stepsRead ??
            "Accounts signed in on this machine may be missing below until it reads again."
          }
          headline={steps}
          tone="warning"
        />
      )}
      {apps && (
        <Notice
          action={<TryAgain onPress={readApps} />}
          detail={appsRead ?? "Some services may be missing."}
          headline="Couldn't read the installed apps."
          tone="warning"
        />
      )}
    </>
  );
};

const LoadingAccounts = () => (
  <Card aria-busy="true">
    <CardContent>
      <BlockStateProvider state="loading">
        <BlockStateRows rows={4} />
      </BlockStateProvider>
    </CardContent>
  </Card>
);

/**
 * Whether every list the rows get their places from has answered once, or failed to. Sorted by name,
 * no row's place depends on the MCP accounts, which come from a list of their own: their rows say
 * Checking until then. Nor does a page wait for them that opened with the last visit's rows: they are
 * never kept, and come into the places those rows have.
 */
const useSettled = () => {
  const [settled, setSettled] = useState(false);
  // As the page was opened: another order chosen later places the rows anew.
  const isByName = useMemo(() => keptSort() === "name", []);
  const cameBack = useAtomValue(listsAreOld);
  const apps = AsyncResult.isInitial(useAtomValue(installed));
  const mcp = AsyncResult.isInitial(useAtomValue(mcpAccountRows));
  const steps = AsyncResult.isInitial(useAtomValue(stepRows));
  const now = settled || !(apps || steps || (mcp && !cameBack && !isByName));
  // Once is enough: this visit's lists arriving before the MCP accounts change nothing of it.
  if (now !== settled) {
    setSettled(now);
  }
  return now;
};

/** Whether a list the accounts come from is being read, a first time or again. */
const useReading = () => {
  const accounts = useAtomValue(snapshot).waiting;
  const mcp = useAtomValue(mcpAccountRows).waiting;
  const steps = useAtomValue(stepRows).waiting;
  return accounts || mcp || steps;
};

/** What a sentence about an input calls it. */
const labelAloud = (input: InputRow) =>
  bothWays((live) => inputAloud(input.label, input, live));

const MINUTE_MS = 60_000;

/** The time, read again every minute, for what the rows say of how long ago something was. */
const useNow = () => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, MINUTE_MS);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
};

type McpInventory = typeof mcpAccountsList.output.Type;
type McpManual = NonNullable<McpInventory["manual"]>;

const NO_SERVERS: McpManual = [];

/** The least time between two reads for a sign-in that should be over: clocks can disagree. */
const OVER_AGAIN_MS = 15_000;

/** And the most, whatever this browser's clock says: a sign-in is open for ten minutes. */
const OVER_WITHIN_MS = 660_000;

/** Reads the list again when an open sign-in ends by itself, which mcp-client tells nobody. */
const useReadWhenOver = (servers: McpManual, read: () => void) => {
  useEffect(() => {
    const ends = servers.flatMap(({ pending_until: until }) =>
      until === undefined ? [] : [Date.parse(until)]
    );
    if (ends.length === 0) {
      return;
    }
    const timer = setTimeout(
      read,
      Math.min(
        Math.max(Math.min(...ends) - Date.now() + 1000, OVER_AGAIN_MS),
        OVER_WITHIN_MS
      )
    );
    return () => {
      clearTimeout(timer);
    };
  }, [read, servers]);
};

/**
 * The MCP accounts. A read that fails takes no row away, and no dialog open on it: its rows stay,
 * say that they can't be checked, and offer nothing to press until a read goes through.
 */
const useMcpInventory = () => {
  const mcp = useAtomValue(mcpAccountRows);
  const mcpProblems = useMcpProblems();
  const refreshMcp = useAtomRefresh(mcpAccountRows);
  const notRead = AsyncResult.isFailure(mcp);
  const last = Option.getOrUndefined(AsyncResult.value(mcp));
  const [inventory, setInventory] = useState<McpInventory>();
  const servers = inventory?.manual ?? NO_SERVERS;
  if (!notRead && last?.manual_status !== "cant_check" && inventory !== last) {
    setInventory(last);
  }
  const mcpFailed = notRead || last?.manual_status === "cant_check";
  const manual = useMemo(
    () =>
      mcpFailed
        ? servers.map((server): McpManual[number] => ({
            ...server,
            actions: [],
            blocked: "cant_check",
          }))
        : servers,
    [mcpFailed, servers]
  );
  useReadWhenOver(manual, refreshMcp);
  const setChanges = useAtomSet(serverChanges);
  // Keep a link for a closed dialog only while its server is waiting.
  useEffect(() => {
    if (inventory?.manual_status === "ready") {
      setChanges((before) => {
        const after = new Map(before);
        for (const [key, { added }] of before) {
          if (
            added !== undefined &&
            !servers.some((row) => row.server === added.server && row.pending)
          ) {
            after.delete(key);
          }
        }
        return after.size === before.size ? before : after;
      });
    }
  }, [inventory, servers, setChanges]);
  const services = useMemo(
    () =>
      notRead
        ? last?.services.map((service): McpRow => ({
            ...service,
            mcp_client: "cant_check",
            unread: true,
          }))
        : last?.services,
    [last, notRead]
  );
  return {
    hasInventory: inventory !== undefined || !mcpFailed,
    canAdd: inventory?.can_add === true,
    proposed: inventory?.proposed ?? [],
    checkingMcp: mcp.waiting || AsyncResult.isInitial(mcp),
    manual,
    mcpFailed,
    mcpProblems,
    neverRead: AsyncResult.isInitial(mcp),
    refreshMcp,
    services,
  };
};

const NoServices = ({
  failed,
  loading,
}: {
  failed: boolean;
  loading: boolean;
}) => {
  if (failed) {
    return null;
  }
  return loading ? (
    <LoadingAccounts />
  ) : (
    <Card>
      <BlockMessage
        description="Install a service and it shows here."
        icon={<Plug />}
        title="Nothing to connect yet"
      />
    </Card>
  );
};

const Body = ({
  ui: { Confirmation, consoleAddress, openTab },
  panelContext,
  data,
  error,
  steps,
  panels,
  refresh,
  waiting,
  undo,
  problems,
  clickedHere,
  fallen,
  sites,
  leaving,
  openingMcp,
  give,
  manage,
  onStart,
  onStopWaiting,
  onContinue,
}: {
  ui: ConsoleUi;
  panelContext: PageRenderProps["panelContext"];
  data: Snapshot | null;
  error: string | null;
  /** The services whose own worker signs them in, and why their last read failed. */
  steps: { readonly rows: readonly StepRow[]; readonly error: string | null };
  panels: Panels | undefined;
  refresh: () => void;
  waiting: readonly Waiting[];
  undo: WaitState["undo"];
  problems: Readonly<Record<string, string>>;
  /** Each suite's last sign-in click that went to iii's browser. */
  clickedHere: Readonly<Record<string, Action>>;
  /** Suites whose last sign-in in iii's browser was refused or ran out. */
  fallen: Readonly<Record<string, true>>;
  sites: WebReadiness;
  leaving: () => void;
  openingMcp: () => void;
  give: Give;
  manage: Manage;
  onStart: Start;
  onStopWaiting: (suite: SuiteRow) => void;
  onContinue: (suite: SuiteRow, wait: Waiting) => void;
}): ReactNode => {
  const {
    canAdd,
    hasInventory,
    proposed,
    checkingMcp,
    manual,
    mcpFailed,
    mcpProblems,
    refreshMcp,
    neverRead,
    services: mcpServices,
  } = useMcpInventory();
  const { apps, failed, keeper, tools } = useInstallations();
  const vault = useAtomValue(vaultAccounts);
  // None after a read that failed: an account may have another key by now, or its name another account.
  const fromVault = AsyncResult.isSuccess(vault) ? vault.value : undefined;
  const opening = useAtomValue(openingNow);
  const readingAccounts = useAtomValue(snapshot).waiting;
  const sitesRead = useAtomValue(webReadiness);
  const checkSites = useAtomRefresh(webReadiness);
  const now = useNow();
  // Learned here once for all rows: what each account goes by, and whether anything is covered.
  const live = useBroadcasting();
  const settled = useSettled();
  const locked = useAtomValue(listsAreOld);
  const serverLocked = locked || mcpFailed;
  const add = useAddServer(consoleAddress);
  const stepsLocked = useIsOld(stepRows);
  const appsOld = useIsOld(installed);
  const { rows } = useMemo(
    () =>
      data === null
        ? { rows: [] }
        : catalogue(
            data,
            steps.rows,
            apps,
            keeper,
            sites,
            mcpServices,
            manual,
            tools,
            fromVault,
            live
          ),
    [
      data,
      steps.rows,
      apps,
      keeper,
      sites,
      mcpServices,
      manual,
      tools,
      fromVault,
      live,
    ]
  );
  const reading = useReading();
  const stepPhases = useAtomValue(phases);
  const removing = useAtomValue(removingNow);
  // Every account of the page, for the list above the services: none until every list has answered.
  const ends = useMemo(
    () =>
      settled && data !== null
        ? listedEnds(rows, {
            accounts: data.accounts,
            live,
            phases: stepPhases,
            removing,
            waiting,
          })
        : [],
    [data, live, removing, rows, settled, stepPhases, waiting]
  );
  const tryAgain = <TryAgain onPress={refresh} />;
  if (data === null && error !== null) {
    return (
      <Card>
        <BlockMessage
          action={tryAgain}
          description={error}
          icon={<CircleAlert />}
          title="Couldn't read the accounts."
          tone="error"
        />
      </Card>
    );
  }
  if (data === null) {
    return <LoadingAccounts />;
  }
  const hasRows = rows.length + mcpProblems.messages.size > 0;
  const empty = hasRows ? undefined : (
    <NoServices
      failed={failed || mcpFailed || steps.error !== null}
      loading={mcpServices === undefined}
    />
  );
  /** One way into a service, with what the page knows of its last sign-in. */
  const entranceOf = (suite: SuiteRow): Entrance => {
    const wait = waiting.find((each) => each.suite === suite.id);
    const exit = suite.cannotStart?.exit;
    return {
      onContinue:
        wait?.inBrowser === undefined
          ? undefined
          : () => {
              onContinue(suite, wait);
            },
      opening: opening.includes(suite.id),
      page: {
        blockedAction:
          exit === undefined
            ? () => (
                <Button
                  disabled={sitesRead.waiting}
                  onClick={error === null ? checkSites : refresh}
                  size="sm"
                  variant="outline"
                >
                  {sitesRead.waiting ? "Checking…" : "Check again"}
                </Button>
              )
            : (onPress) => (
                <OpenExitApp
                  exit={exit}
                  leaving={() => {
                    leaving();
                    onPress();
                  }}
                  panels={panels}
                />
              ),
        clickedHere: clickedHere[suite.id],
        fallen: fallen[suite.id] === true,
        locked,
        openTab,
        reading: readingAccounts,
        retry:
          suite.needsApp === undefined
            ? retryable(wait?.retry, data.services)
            : undefined,
      },
      problem: problems[suite.id] ?? null,
      suite,
      wait,
    };
  };
  const renderSuite = (suite: SuiteRow, start: Start): ReactNode => (
    <Confirmation key={suite.id}>
      <SuiteFlow
        {...entranceOf(suite)}
        give={give}
        logo={<SuiteLogo suite={suite} />}
        manage={manage}
        now={now}
        onStart={start}
        onStopWaiting={onStopWaiting}
        otherWays={suite.otherWays?.map(entranceOf)}
      />
    </Confirmation>
  );
  return (
    <>
      <KeyLeft />
      {data.warning !== undefined && (
        <Notice
          detail={`${data.warning.reason} (${data.warning.code})`}
          headline={
            data.warning.code === "http_exposed"
              ? "The sign-in pages here can be reached without the check of who you are. That's closed in the server's own setup."
              : "Handing sign-ins to other parts of this server and making keys for coding agents are off. They're turned back on in the server's own setup."
          }
          tone={data.warning.code === "http_exposed" ? "bad" : "warning"}
        />
      )}
      <NotRead
        apps={failed}
        lists={error}
        now={now}
        onRetry={refresh}
        steps={steps.error}
      />
      {mcpFailed && (
        <Notice
          tone="warning"
          headline="Couldn't check MCP accounts."
          detail="Some servers may be missing."
          action={
            <Button
              disabled={checkingMcp}
              onClick={refreshMcp}
              size="sm"
              variant="outline"
            >
              Check MCP accounts
            </Button>
          }
        />
      )}
      {(hasRows || hasInventory) && (
        <AccountsAndApps
          give={give}
          locked={locked}
          problems={problems}
          suites={rows.flatMap((row) => row.suites)}
          target={panelContext?.id}
        >
          <RowPresses>
            <Services
              asking={
                new Set(askingOf(ends).map(({ shown: { service } }) => service))
              }
              empty={empty}
              renderAfter={({ show }) => (
                <AddServer
                  add={add}
                  canAdd={canAdd}
                  locked={serverLocked}
                  manual={manual}
                  proposed={proposed}
                  openTab={openTab}
                  openingSettings={openingMcp}
                  panels={panels}
                  show={show}
                />
              )}
              renderNeeds={(reach) => (
                <NeedsYou
                  all={ends}
                  give={give}
                  locked={(from) => (from === "step" ? stepsLocked : locked)}
                  problems={problems}
                  proposals={{
                    canAdd,
                    connect: add.connect,
                    locked: serverLocked,
                    rows: proposed,
                    show: reach.show,
                  }}
                  reach={reach}
                  reading={reading}
                />
              )}
              settled={settled}
              panelContext={panelContext}
              services={data.services}
              active={
                new Set([...waiting, ...undo].map((entry) => entry.suite))
              }
              renderMcpProblems={mcpProblems.renderMissing}
              renderMcp={(service, onMcpStart) =>
                service.manual === undefined ? (
                  <McpFlow
                    key={service.id}
                    locked={locked}
                    logo={
                      <RowLogo declared={service.logo} service={service.id} />
                    }
                    neverRead={neverRead}
                    now={now}
                    onStart={onMcpStart}
                    openTab={openTab}
                    problem={problems[service.id]}
                    reading={checkingMcp}
                    service={service}
                    wait={waiting.find((each) => each.suite === service.id)}
                  />
                ) : (
                  <ManualFlow
                    account={service.manual}
                    locked={serverLocked}
                    key={service.id}
                    logo={<RowLogo service="mcp-client" />}
                    now={now}
                    openingSettings={openingMcp}
                    openTab={openTab}
                    panels={panels}
                    problems={mcpProblems}
                    shown={service}
                  />
                )
              }
              renderStep={(row, secondary) => (
                <StepFlow
                  heading={
                    secondary ? `${row.name} on this machine` : undefined
                  }
                  key={row.id}
                  logo={<RowLogo service={row.id} />}
                  now={now}
                  panels={panels}
                  row={row}
                />
              )}
              rows={rows}
              onStart={onStart}
              render={renderSuite}
            />
          </RowPresses>
          {!failed &&
            !appsOld &&
            apps.map(({ worker, limits_page: page }) =>
              page === undefined ? null : (
                <p className={QUIET} key={worker}>
                  <a
                    className="underline"
                    href={`#/${encodeURIComponent(page.id)}`}
                  >
                    {page.label}
                  </a>
                </p>
              )
            )}
        </AccountsAndApps>
      )}
    </>
  );
};

export const AccountsPage = ({
  ui,
  panelContext,
  onRequestClose,
  panels,
}: PageRenderProps & {
  ui: ConsoleUi;
  /** The console's panels (host.panels), which a web account's sign-in opens iii's Browser in. */
  panels?: Panels | undefined;
}) => {
  const { LiveRegion, PageHeader, PageMain, PageShell, Confirmation } = ui;
  const { confirm } = useRowDialogs();
  const { data, error } = useAtomValue(shown);
  const areOld = useAtomValue(listsAreOld);
  const steps = useStepRows();
  // This page's pane: a sheet holding a secret closes when the pane is hidden.
  const { pane, rootRef } = usePane();
  const refresh = useAtomRefresh(shown);
  // Review opens a separate tab. Refresh on return without observing the Allow form's payload.
  const reviewing = data?.services.some(
    (service) =>
      service.declared?.review_accounts?.some(
        ({ url }) => url !== undefined
      ) === true
  );
  useEffect(() => {
    if (reviewing !== true) {
      return;
    }
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
    };
  }, [reviewing, refresh]);
  const [{ waiting, undo }, dispatch] = useAtom(waitState);
  // A tab that came back from a sign-in: its row says how that ended, once. Asked of this visit's
  // lists alone: it counts as said even where they don't have the service.
  useEffect(() => {
    const wait =
      data === null || areOld ? undefined : takeReturn(panelContext, data);
    if (wait !== undefined) {
      dispatch(wait);
    }
  }, [areOld, panelContext, data, dispatch]);
  const kept = useAtomValue(suiteProblems);
  const live = useBroadcasting();
  const problems = useMemo(() => readAll(kept, live), [kept, live]);
  const leaving = usePanelReturn(rootRef, useAtomRefresh(webReadiness));
  const openingMcp = usePanelReturn(rootRef, useAtomRefresh(mcpAccountRows));
  const checkedSites = useAtomValue(webReadiness);
  // Keep the last answer during a refresh so an open account form stays mounted.
  // A failed list read leaves the old rows visible, but cannot confirm readiness.
  const sites: WebReadiness = AsyncResult.isFailure(checkedSites)
    ? new Map(
        data?.services.map(({ suite }) => [
          suite,
          {
            message:
              "Couldn't check website sign-in. Try reading the list again.",
          },
        ])
      )
    : AsyncResult.getOrElse(checkedSites, () => new Map());
  const pressContinue = useAtomSet(continueSignIn);
  const finish = useAtomSet(continueSignIn, { mode: "promise" });
  const announcement = useAnnouncement();
  const start = useAtomSet(startSignIn);
  // Asked before any click, so a click that cannot go to iii's browser opens its tab at once.
  const hereAnswer = useAtomValue(canSignInHere);
  const readiness = AsyncResult.isSuccess(hereAnswer)
    ? hereAnswer.value
    : NO_READINESS;
  const fallen = useAtomValue(hereFallback);
  // A second click on a suite whose sign-in is opening does nothing: startSignIn leaves it alone.
  const opening = useAtomValue(openingNow);
  const [clickedHere, setClickedHere] = useState<
    Readonly<Record<string, Action>>
  >({});
  // The page's sends in flight, by what each sends; a change draws the rows again.
  const [, setSendsChanged] = useState(0);
  const sends = useMemo(
    () =>
      sendsInFlight(() => {
        setSendsChanged((count) => count + 1);
      }),
    []
  );
  // Promises, so a form that sends a credential stays inert until its call settles.
  const discard = useAtomSet(removeApp, { mode: "promise" });
  // Where a click's sign-in goes, with the tab it needs opened here, inside the click.
  const signInFrom = useCallback(
    (suite: SuiteRow, action: Action, way: SignInWay): SignInStart => {
      const given: Mutable<SignInStart> = { action, suite };
      if (panels !== undefined) {
        given.panels = panels;
      }
      // startSignIn goes where the page chose: iii's browser when asked with no tab, else the tab
      // opened here, in the click; a web account's sign-in opens iii's Browser panel and no tab.
      const here = goesHere(readiness, suite, action, way);
      const inBrowser = inBrowserOf(way);
      if (suite.providerTab === true) {
        given.confirm = async (words) => await confirmPrivate(confirm, words);
      }
      if (here && inBrowser !== undefined) {
        given.inBrowser = inBrowser;
      } else if (suite.providerTab === true) {
        // The confirmation click opens the provider tab, and a refusal opens nothing. With no
        // question to come, this click is the last one a tab can open in.
        given.browser =
          action.confirmed === true
            ? openedAhead(ui.openTab())
            : {
                console: ui.consoleAddress(),
                host: window.location.hostname,
                open: () => window.open("", "_blank"),
              };
      } else if (opensTab(readiness, suite, action, way)) {
        given.browser =
          action.consent === undefined
            ? ui.openTab()
            : openedAhead(ui.openTab());
      }
      if (suite.byCode === true) {
        given.console = ui.consoleAddress();
      }
      setClickedHere((earlier) =>
        afterClick(earlier, suite, here ? action : undefined)
      );
      return given;
    },
    [confirm, panels, readiness, ui]
  );
  const save = useAtomSet(saveApp, { mode: "promise" });
  const link = useAtomSet(linkKeyHere, { mode: "promise" });
  const askConsent = useAtomSet(consentHere);
  const giveOne = useAtomSet(giveInput, { mode: "promise" });
  const putAway = useAtomSet(putAwayInputs);
  const give = useMemo<Give>(
    () => ({
      // A pasted key, an input's text or a file's bytes go in a holder the call empties, as
      // an app's secret does, so the atom keeps nothing of them.
      pending: (key) => sends.has(key),
      consent: async (suite, account, service, isWanted) => {
        const { promise, resolve } = Promise.withResolvers<
          string | undefined
        >();
        const asked = { answer: resolve, isWanted, service, suite };
        askConsent(account === undefined ? asked : { ...asked, account });
        return await promise;
      },
      // Each send runs once per key at a time on the page, whatever is drawn again meanwhile.
      linkKey: async (suite, { consent, ...given }) => {
        await sends.run(keySend(suite), async () => {
          if (consent === undefined) {
            await link(keyForPage(suite, given));
            return;
          }
          const replace = await consent();
          if (replace !== undefined) {
            await link(keyForPage(suite, { ...given, replace }));
          }
        });
      },
      giveInput: async (suite, row, input, { fileBase64, text }) => {
        const { account } = row;
        const given: Mutable<InputGiven> = {
          account,
          input: input.name,
          label: labelAloud(input),
          service: input.service,
          suite,
          who: whoAloud(suite, row),
        };
        if (input.ahead?.for !== undefined) {
          given.forId = input.ahead.for.id;
        }
        if (fileBase64 !== undefined) {
          given.fileBase64 = pastedOnce(fileBase64);
        }
        if (text !== undefined) {
          given.text = pastedOnce(text);
        }
        await sends.run(inputSend(account, input), async () => {
          await giveOne(given);
        });
      },
      putAwayInputs: (suite, row, inputs) => {
        putAway({
          account: row.account,
          inputs: inputs.map(({ ahead, name, service }) => ({
            forId: ahead?.for?.id,
            input: name,
            service,
          })),
          suite,
        });
      },
      removeApp: async (suite, ref) => {
        await sends.run(appSend(suite), async () => {
          await discard({ suite, ref });
        });
      },
      saveApp: async (suite, app) => {
        // The secrets go in holders the call empties, so the atom keeps nothing of them.
        await sends.run(appSend(suite), async () => {
          await save(appForPage(suite, app));
        });
      },
      saveAppAndSignIn: async (suite, app) => {
        await sends.run(appSend(suite), async () => {
          const input: Mutable<Action["input"]> = { ...suite.connect.input };
          if (app.site !== undefined) {
            input.site = app.site.toLowerCase();
          }
          // The form showed the address to allow, beside the button the person pressed.
          const action: Action = { ...suite.connect, confirmed: true, input };
          await save({
            ...appForPage(suite, app),
            signIn: signInFrom(suite, action, "here"),
          });
        });
      },
    }),
    [askConsent, discard, giveOne, link, putAway, save, sends, signInFrom]
  );

  const setDefault = useAtomSet(makeDefault);
  const rename = useAtomSet(renameHere);
  const unname = useAtomSet(unnameHere);
  const saveUses = useAtomSet(saveUsesHere, { mode: "promise" });
  const remove = useAtomSet(removeHere);
  const endSignIn = useAtomSet(cancelSignIn);
  const askAgain = useAtomSet(checkAgain);
  const drop = useAtomSet(discardSignIn, { mode: "promise" });
  const deleteOne = useAtomSet(deleteInput, { mode: "promise" });
  const manage = useMemo<Manage>(
    () => ({
      saveUses: async (suite, row, change) =>
        await saveUses({
          ...change,
          account: row.account,
          suite,
          who: whoAloud(suite, row),
        }),
      makeDefault: (suite, row) => {
        setDefault({
          account: row.account,
          suite,
          who: whoAloud(suite, row),
        });
      },
      remove: (suite, row) => {
        remove({ account: row.account, suite, who: whoAloud(suite, row) });
      },
      cancelSignIn: (suite, row, wait) => {
        endSignIn({ row, suite, wait });
      },
      deleteInput: async (suite, row, input) =>
        await deleteOne({
          account: row.account,
          ...(input.ahead?.for !== undefined && { forId: input.ahead.for.id }),
          input: input.name,
          label: labelAloud(input),
          service: input.service,
          suite,
          who: whoAloud(suite, row),
        }),
      finishSignIn: async (suite, row) => {
        if (row.openSignIn !== undefined) {
          await finish({
            account: row.account,
            service: row.openSignIn.service,
            suite,
          });
        }
      },
      openTab:
        panels === undefined
          ? undefined
          : (tab) => {
              panels.open({
                context: { sessionId: tab },
                pageId: BROWSER_PAGE,
              });
            },
      checkAgain: (suite, row) => {
        const at = unconfirmedAt(suite, row);
        if (at !== undefined) {
          askAgain(at);
        }
      },
      discard: async (suite, row) => {
        const at = unconfirmedAt(suite, row);
        if (at !== undefined) {
          await drop(at);
        }
      },
      rename: (suite, row, to) => {
        rename(renameInput(suite, row, to));
      },
      unname: (suite, row) => {
        unname({ account: row.account, suite, who: whoAloud(suite, row) });
      },
    }),
    [
      askAgain,
      deleteOne,
      drop,
      endSignIn,
      finish,
      saveUses,
      panels,
      remove,
      rename,
      setDefault,
      unname,
    ]
  );

  const onStart = useCallback<Start>(
    (suite, action, way = "here") => {
      if (
        opening.includes(suite.id) ||
        (suite.takes === "web" && suite.webOptions?.ready !== true)
      ) {
        return;
      }
      start(signInFrom(suite, action, way));
    },
    [opening, signInFrom, start]
  );

  const onContinue = useCallback(
    (suite: SuiteRow, wait: Waiting) => {
      if (wait.account !== undefined && wait.inBrowser !== undefined) {
        pressContinue({
          account: wait.account,
          service: wait.inBrowser.service,
          suite,
        });
      }
    },
    [pressContinue]
  );

  const onStopWaiting = useCallback(
    (suite: SuiteRow) => {
      dispatch({ suite: suite.id, type: "stop" });
    },
    [dispatch]
  );

  return (
    <PageShell>
      <PageHeader
        description="Outside services iii uses on your behalf"
        icon={<Plug size={16} />}
        {...(onRequestClose === undefined ? {} : { onClose: onRequestClose })}
        title="Connections"
      />
      <PageMain>
        <PageScroll label="Connections">
          <Updating />
          <Blocks>
            <div
              className="@container mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 p-4"
              ref={rootRef}
            >
              <PaneContext value={pane}>
                <ReadinessContext value={readiness}>
                  <DescriptionRemoval confirm={confirm} locked={areOld}>
                    <Confirmation>
                      <Body
                        ui={ui}
                        panelContext={panelContext}
                        clickedHere={clickedHere}
                        data={data}
                        panels={panels}
                        steps={steps}
                        fallen={fallen}
                        error={error}
                        give={give}
                        manage={manage}
                        sites={sites}
                        leaving={leaving}
                        openingMcp={openingMcp}
                        onContinue={onContinue}
                        onStart={onStart}
                        onStopWaiting={onStopWaiting}
                        problems={problems}
                        refresh={refresh}
                        waiting={waiting}
                        undo={undo}
                      />
                    </Confirmation>
                  </DescriptionRemoval>
                </ReadinessContext>
              </PaneContext>
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
      <LiveRegion announcement={announcement} />
    </PageShell>
  );
};
