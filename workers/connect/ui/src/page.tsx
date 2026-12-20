// The "Accounts" page: first where the person's keys are kept (keeper-view.tsx), then every service a running worker offers, by the sign-in it shares, with each
// account and its state. Connect, Reconnect and Turn on open connect's published sign-in in iii's
// browser where connect says it can (here.ts), else in a new tab, or a web account's in iii's
// Browser panel, with Continue on its row; the page reads again when connect says an account
// changed, so closing that tab brings the person back here with the result already shown. Each
// account's menu (manage.tsx) makes it the default, renames, labels or removes it, and a suite with
// an app brings in an account signed in elsewhere. Its state, reads and calls are the atoms in state.ts.
import {
  LiveRegion,
  PageHeader,
  PageMain,
  PageShell,
} from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import {
  BlockMessage,
  BlockStateProvider,
  BlockStateRows,
} from "console-blocks/blocks/block-state";
import { Tag } from "console-blocks/blocks/tag";
import { Blocks } from "console-blocks/react";
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "console-blocks/ui/tabs";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
} from "iii-effect-ui/react";
import { CircleAlert, Plug, TriangleAlert } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import type { ReactNode } from "react";

import { appSend, inputSend, keySend } from "./actions.ts";
import type { Give, Start } from "./actions.ts";
import type { SecretField } from "./give.tsx";
import {
  NO_READINESS,
  ReadinessContext,
  afterClick,
  goesHere,
  inBrowserOf,
} from "./here.ts";
import { InstalledView } from "./installed-view.tsx";
import { installedOf, rowsAbove } from "./installed.ts";
import { KeeperView } from "./keeper-view.tsx";
import { accountTitle, renameInput, suitesUnder } from "./look.ts";
import type { Tab } from "./look.ts";
import type { Manage } from "./manage.tsx";
import { McpClientsView } from "./mcp-clients-view.tsx";
import { sendsInFlight } from "./one-send.ts";
import { PaneContext, usePane } from "./pane-visible.ts";
import { RefusedRegistration, refusedUnder } from "./refused-registration.tsx";
import { webSignInOf } from "./sign-in-tab.ts";
import type { Opener, Panels } from "./sign-in-tab.ts";
import {
  announcement as said,
  canSignInHere,
  cannotStart,
  hereFallback,
  checkImportHere,
  continueSignIn,
  forgetInput,
  installed,
  giveInput,
  openingNow,
  importHere,
  labelHere,
  consentHere,
  linkKeyHere,
  makeDefault,
  problems as suiteProblems,
  removeHere,
  renameHere,
  pastedOnce,
  saveApp,
  shown,
  startSignIn,
  waitState,
} from "./state.ts";
import type { InputGiven, SignInStart } from "./state.ts";
import { StepRowView, useStepRows } from "./step-rows.tsx";
import { stepsUnder } from "./steps.ts";
import type { StepRow } from "./steps.ts";
import { SuiteView, UnservedServices } from "./suite-view.tsx";
import { suitesOf } from "./suites.ts";
import type { Action, Mutable, Snapshot, SuiteRow } from "./suites.ts";
import { countsOf, servicesLine } from "./tally.ts";
import type { Waiting, WaitState } from "./waiting.ts";

/**
 * The tab a click opens, inside the click itself so no popup blocker stops it, handed to the
 * sign-in flow as the one it opens: the flow runs after the click has returned.
 */
const openedNow = (): Opener => {
  const tab = window.open("", "_blank");
  return {
    host: window.location.hostname,
    open: () => tab,
  };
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

const TABS: readonly { readonly value: Tab; readonly label: string }[] = [
  { label: "All", value: "all" },
  { label: "Needs attention", value: "attention" },
  { label: "Connected", value: "connected" },
  { label: "Available", value: "available" },
];

/** What a tab with no suite under it says. */
const EMPTY_TAB: Readonly<Record<Tab, string>> = {
  all: "Nothing to connect yet.",
  attention: "Nothing needs you.",
  available: "Everything is connected.",
  connected: "Nothing connected yet.",
};

/** The services, by sign-in, under the kit's Integrations tabs. */
const Services = ({
  refused,
  suites,
  steps,
  render,
  onStart,
  renderStep,
}: {
  refused: NonNullable<Snapshot["refused_registrations"]>;
  suites: readonly SuiteRow[];
  /** The services whose own worker signs them in, drawn beside the suites. */
  steps: readonly StepRow[];
  render: (suite: SuiteRow, start: Start) => ReactNode;
  onStart: Start;
  renderStep: (row: StepRow) => ReactNode;
}) => {
  const [tab, setTab] = useState<Tab>("all");
  // Starting a web sign-in creates a waiting account. Keep its row here for Continue
  // and Reopen, even if that moves it out of the selected filter, until the person leaves.
  const [keep, setKeep] = useState<ReadonlySet<string>>(new Set());
  const renderRow = (row: SuiteRow): ReactNode =>
    render(row, (suite, action, way) => {
      if (suite.takes === "web" && tab !== "all") {
        setKeep((before) => new Set(before).add(row.id));
      }
      onStart(suite, action, way);
    });
  const under = useMemo(
    (): Readonly<Record<Tab, readonly SuiteRow[]>> => ({
      all: suitesUnder(suites, "all"),
      attention: suitesUnder(
        suites,
        "attention",
        tab === "attention" ? keep : undefined
      ),
      available: suitesUnder(
        suites,
        "available",
        tab === "available" ? keep : undefined
      ),
      connected: suitesUnder(
        suites,
        "connected",
        tab === "connected" ? keep : undefined
      ),
    }),
    [suites, tab, keep]
  );
  const stepsIn = useMemo(
    (): Readonly<Record<Tab, readonly StepRow[]>> => ({
      all: stepsUnder(steps, "all"),
      attention: stepsUnder(steps, "attention"),
      available: stepsUnder(steps, "available"),
      connected: stepsUnder(steps, "connected"),
    }),
    [steps]
  );
  const counts = useMemo(
    () => countsOf(suites, steps, refused.length),
    [suites, steps, refused.length]
  );
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Services</h2>
        </CardTitle>
        <CardDescription>{servicesLine(counts)}</CardDescription>
      </CardHeader>
      <CardContent>
        <Tabs
          onValueChange={(value) => {
            const found = TABS.find((each) => each.value === value);
            if (found !== undefined) {
              setKeep(new Set());
              setTab(found.value);
            }
          }}
          value={tab}
        >
          <TabsList className="max-w-full flex-wrap justify-start group-data-horizontal/tabs:h-auto">
            {TABS.map((each) => {
              const count =
                under[each.value].length +
                stepsIn[each.value].length +
                refusedUnder(refused, each.value).length;
              return (
                <TabsTrigger key={each.value} value={each.value}>
                  {each.label}
                  {each.value !== "all" && count > 0 && (
                    <Tag
                      tone={each.value === "attention" ? "warning" : "neutral"}
                    >
                      {count}
                    </Tag>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
          {TABS.map((each) => {
            const listed = under[each.value];
            const stepRows = stepsIn[each.value];
            const refusals = refusedUnder(refused, each.value);
            return (
              <TabsContent className="mt-2" key={each.value} value={each.value}>
                {listed.length + stepRows.length + refusals.length === 0 ? (
                  <p className="text-muted-foreground border-t py-8 text-center text-sm">
                    {EMPTY_TAB[each.value]}
                  </p>
                ) : (
                  <ul className="flex flex-col divide-y border-t">
                    {refusals.map((row) => (
                      <RefusedRegistration
                        key={`refused/${row.worker}/${row.service ?? ""}`}
                        row={row}
                      />
                    ))}
                    {stepRows.map(renderStep)}
                    {listed.map(renderRow)}
                  </ul>
                )}
              </TabsContent>
            );
          })}
        </Tabs>
      </CardContent>
    </Card>
  );
};

const Body = ({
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
  notReady,
  give,
  manage,
  onStart,
  onStopWaiting,
  onContinue,
}: {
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
  notReady: ReadonlyMap<string, string> | undefined;
  give: Give;
  manage: Manage;
  onStart: Start;
  onStopWaiting: (suite: SuiteRow) => void;
  onContinue: (suite: SuiteRow, wait: Waiting) => void;
}): ReactNode => {
  const suites = useMemo(
    () =>
      data === null
        ? []
        : suitesOf(data.services, data.accounts, data.clients, notReady),
    [data, notReady]
  );
  const tryAgain = (
    <Button onClick={refresh} size="sm" variant="outline">
      Try again
    </Button>
  );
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
    return (
      <Card aria-busy="true">
        <CardContent>
          <BlockStateProvider state="loading">
            <BlockStateRows rows={4} />
          </BlockStateProvider>
        </CardContent>
      </Card>
    );
  }
  const refused = data.refused_registrations ?? [];
  const hasRows = suites.length + steps.rows.length + refused.length > 0;
  if (!hasRows && (data.unserved?.length ?? 0) === 0) {
    return (
      <Card>
        <BlockMessage
          description="Install a service, such as todoist, and it shows here."
          icon={<Plug />}
          title="Nothing to connect yet"
        />
      </Card>
    );
  }
  const renderSuite = (suite: SuiteRow, start: Start): ReactNode => {
    const wait = waiting.find((each) => each.suite === suite.id);
    return (
      <SuiteView
        renderWay={(way): ReactNode => renderSuite(way, start)}
        undo={undo.find((entry) => entry.suite === suite.id)?.action}
        clickedHere={clickedHere[suite.id]}
        fallen={fallen[suite.id] === true}
        give={give}
        key={suite.id}
        manage={manage}
        onContinue={
          wait?.inBrowser === undefined
            ? undefined
            : () => {
                onContinue(suite, wait);
              }
        }
        onStart={start}
        onStopWaiting={onStopWaiting}
        problem={problems[suite.id] ?? null}
        suite={suite}
        waiting={wait !== undefined}
      />
    );
  };
  return (
    <>
      {data.warning !== undefined && (
        <Notice
          detail={`${data.warning.reason} (${data.warning.code})`}
          headline={
            data.warning.code === "http_exposed"
              ? "The sign-in pages here can be reached without the check of who you are. That's closed in the server's own setup."
              : "Handing sign-ins to other parts of this server is off. It's turned back on in the server's own setup."
          }
          tone={data.warning.code === "http_exposed" ? "bad" : "warning"}
        />
      )}
      {error !== null && (
        <Notice
          action={tryAgain}
          detail={error}
          headline="This may be out of date: the last read failed."
          tone="warning"
        />
      )}
      {steps.error !== null && (
        <Notice
          detail="Accounts signed in on this machine may be missing below until it reads again."
          headline={steps.error}
          tone="warning"
        />
      )}
      {hasRows && (
        <Services
          refused={refused}
          renderStep={(row) => (
            <StepRowView key={row.id} panels={panels} row={row} />
          )}
          steps={steps.rows}
          onStart={onStart}
          render={renderSuite}
          suites={suites}
        />
      )}
    </>
  );
};

export const AccountsPage = ({
  onRequestClose,
  panels,
  secretField,
}: PageRenderProps & {
  /** The console's panels (host.panels), which a web account's sign-in opens iii's Browser in. */
  panels?: Panels;
  /** The console's secrets field (host.components.SecretKeyField), when it has one. */
  secretField?: SecretField;
}) => {
  const { data, error } = useAtomValue(shown);
  const steps = useStepRows();
  // This page's pane: a sheet holding a secret closes when the pane is hidden.
  const { pane, rootRef } = usePane();
  // Every installed worker and what it needs, shown once read; a failed read shows nothing of it.
  const declared = Option.getOrUndefined(
    AsyncResult.value(useAtomValue(installed))
  );
  const refresh = useAtomRefresh(shown);
  const [{ waiting, undo }, dispatch] = useAtom(waitState);
  const problems = useAtomValue(suiteProblems);
  // Why each web suite's sign-in cannot start now; until read, every row offers its sign-in.
  const notReady = Option.getOrUndefined(
    AsyncResult.value(useAtomValue(cannotStart))
  );
  const pressContinue = useAtomSet(continueSignIn);
  const announcement = useAtomValue(said);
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
  const save = useAtomSet(saveApp, { mode: "promise" });
  const link = useAtomSet(linkKeyHere, { mode: "promise" });
  const askConsent = useAtomSet(consentHere, { mode: "promise" });
  const giveOne = useAtomSet(giveInput, { mode: "promise" });
  const forgetOne = useAtomSet(forgetInput);
  const give = useMemo<Give>(
    () => ({
      field: secretField,
      // A pasted key, an input's reference or a file's bytes go in a holder the call empties, as
      // an app's secret does, so the atom keeps nothing of them.
      pending: (key) => sends.has(key),
      // The service whose copy it is: a key's, or the one the row's sign-in starts with.
      consent: async (suite, account) => {
        const service =
          suite.keyHere?.service ??
          (suite.connect.kind === "sign-in"
            ? suite.connect.input.service
            : suite.id);
        return Option.getOrUndefined(
          await askConsent(
            account === undefined
              ? { service, suite }
              : { account, service, suite }
          )
        );
      },
      // Each send runs once per key at a time on the page, whatever is drawn again meanwhile.
      linkKey: async (suite, { key, ...given }) => {
        const service = suite.keyHere?.service ?? suite.id;
        await sends.run(keySend(suite), async () => {
          await link(
            key === undefined
              ? { ...given, service, suite }
              : { ...given, key: pastedOnce(key), service, suite }
          );
        });
      },
      giveInput: async (suite, row, input, { fileBase64, secret }) => {
        const { account } = row;
        const given: Mutable<InputGiven> = {
          account,
          input: input.name,
          label: input.label,
          service: input.service,
          suite,
          who: accountTitle(row).title,
        };
        if (fileBase64 !== undefined) {
          given.fileBase64 = pastedOnce(fileBase64);
        }
        if (secret !== undefined) {
          given.secret = pastedOnce(secret);
        }
        await sends.run(inputSend(account, input), async () => {
          await giveOne(given);
        });
      },
      forgetInput: (suite, row, input) => {
        forgetOne({
          account: row.account,
          input: input.name,
          label: input.label,
          service: input.service,
          suite,
          who: accountTitle(row).title,
        });
      },
      saveApp: async (suite, { secret, ...app }) => {
        // The secret goes in a holder the call empties, so the atom keeps nothing of it.
        await sends.run(appSend(suite), async () => {
          await save(
            secret === undefined
              ? { ...app, suite }
              : { ...app, secret: pastedOnce(secret), suite }
          );
        });
      },
    }),
    [askConsent, forgetOne, giveOne, link, save, secretField, sends]
  );

  const setDefault = useAtomSet(makeDefault);
  const rename = useAtomSet(renameHere);
  const label = useAtomSet(labelHere);
  const remove = useAtomSet(removeHere);
  const check = useAtomSet(checkImportHere, { mode: "promise" });
  const bringIn = useAtomSet(importHere, { mode: "promise" });
  const manage = useMemo<Manage>(
    () => ({
      bringIn: async (given) => {
        await bringIn(given);
      },
      checkImport: async (given) => await check(given),
      label: (suite, row, labels) => {
        label({
          account: row.account,
          labels,
          suite,
          who: accountTitle(row).title,
        });
      },
      makeDefault: (suite, row) => {
        setDefault({
          account: row.account,
          suite,
          who: accountTitle(row).title,
        });
      },
      remove: (suite, row) => {
        remove({ account: row.account, suite, who: accountTitle(row).title });
      },
      rename: (suite, row, to) => {
        rename(renameInput(suite, row, to));
      },
    }),
    [bringIn, check, label, remove, rename, setDefault]
  );

  const onStart = useCallback<Start>(
    (suite, action, way = "here") => {
      if (opening.includes(suite.id)) {
        return;
      }
      const given: Mutable<SignInStart> = { action, suite };
      if (panels !== undefined) {
        given.panels = panels;
      }
      // startSignIn goes where the page chose: iii's browser when asked with no tab, else the tab
      // opened here, in the click; a web account's sign-in opens iii's Browser panel and no tab.
      const here = goesHere(readiness, suite, action, way);
      const inBrowser = inBrowserOf(way);
      if (here && inBrowser !== undefined) {
        given.inBrowser = inBrowser;
      } else if (webSignInOf(suite, action) === undefined) {
        given.browser = openedNow();
      }
      setClickedHere((earlier) =>
        afterClick(earlier, suite, here ? action : undefined)
      );
      start(given);
    },
    [opening, panels, readiness, start]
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
        onClose={onRequestClose}
        title="Connections"
      />
      <PageMain>
        <PageScroll label="Connections">
          <Blocks>
            <div
              className="@container mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-4 p-4"
              ref={rootRef}
            >
              <PaneContext value={pane}>
                <KeeperView />
                <ReadinessContext value={readiness}>
                  <Body
                    clickedHere={clickedHere}
                    data={data}
                    panels={panels}
                    steps={steps}
                    fallen={fallen}
                    error={error}
                    give={give}
                    manage={manage}
                    notReady={notReady}
                    onContinue={onContinue}
                    onStart={onStart}
                    onStopWaiting={onStopWaiting}
                    problems={problems}
                    refresh={refresh}
                    waiting={waiting}
                    undo={undo}
                  />
                </ReadinessContext>
                <UnservedServices rows={data?.unserved ?? []} />
                <McpClientsView />
                {declared !== undefined && data !== null && (
                  <InstalledView
                    installed={installedOf(
                      declared,
                      rowsAbove(
                        data.services,
                        steps.rows.map((row) => row.worker)
                      )
                    )}
                  />
                )}
              </PaneContext>
            </div>
          </Blocks>
        </PageScroll>
      </PageMain>
      <LiveRegion announcement={announcement} />
    </PageShell>
  );
};
