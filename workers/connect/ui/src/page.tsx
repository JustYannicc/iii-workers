// The "Accounts" page: every service a running worker offers, by the sign-in it shares, with each
// account and its state. Connect, Reconnect and Turn on open connect's published sign-in in a new
// tab, or a web account's in iii's Browser panel, with Continue on its row; the page reads again when connect says an account changed, so closing that tab brings the
// person back here with the result already shown. Each account's menu (manage.tsx) makes it the
// default, renames, labels or removes it, and a suite with an app brings in an account signed in
// elsewhere. Its state, reads and calls are the atoms in state.ts.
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
import type { PageRenderProps } from "@iii-dev/console-ui";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
} from "iii-effect-ui/react";
import { Plug } from "lucide-react";
import { useCallback, useMemo } from "react";
import type { ReactNode } from "react";

import type { SecretField } from "./give.tsx";
import { InstalledView } from "./installed-view.tsx";
import { installedOf } from "./installed.ts";
import type { Manage } from "./manage.tsx";
import { McpClientsView } from "./mcp-clients-view.tsx";
import { webSignInOf } from "./sign-in-tab.ts";
import type { Opener, Panels } from "./sign-in-tab.ts";
import {
  announcement as said,
  cannotStart,
  checkImportHere,
  continueSignIn,
  forgetInput,
  installed,
  giveInput,
  importHere,
  labelHere,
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
import type { InputGiven } from "./state.ts";
import { SuiteView } from "./suite-view.tsx";
import type { Give, Start } from "./suite-view.tsx";
import { suitesOf } from "./suites.ts";
import type { Mutable, Snapshot, SuiteRow } from "./suites.ts";
import type { Waiting } from "./waiting.ts";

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

const Body = ({
  data,
  error,
  refresh,
  waiting,
  problems,
  notReady,
  give,
  manage,
  onStart,
  onStopWaiting,
  onContinue,
}: {
  data: Snapshot | null;
  error: string | null;
  refresh: () => void;
  waiting: readonly Waiting[];
  problems: Readonly<Record<string, string>>;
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
  if (data === null && error !== null) {
    return (
      <StatusPanel
        action={
          <Button onClick={refresh} size="sm" variant="secondary">
            Try again
          </Button>
        }
        detail={error}
        headline="Couldn't read connect's accounts."
        variant="alert"
      />
    );
  }
  if (data === null) {
    return (
      <div aria-busy="true" className="connect-ui-loading">
        <Skeleton className="connect-ui-skeleton-line" />
        <Skeleton className="connect-ui-skeleton-card" />
        <Skeleton className="connect-ui-skeleton-card" />
      </div>
    );
  }
  if (suites.length === 0) {
    return (
      <EmptyState
        description="Start a worker that registers a service, such as todoist, and it shows here."
        icon={Plug}
        title="Nothing to connect yet"
      />
    );
  }
  return (
    <div className="connect-ui-suites">
      {data.warning !== undefined && (
        <StatusPanel
          detail={`${data.warning.reason} (${data.warning.code})`}
          headline={
            data.warning.code === "http_exposed"
              ? "Connect's pages can be reached around the address that checks who you are."
              : "Handing sign-ins to other workers is off."
          }
          variant={data.warning.code === "http_exposed" ? "alert" : "warn"}
        />
      )}
      {error !== null && (
        <StatusPanel
          action={
            <Button onClick={refresh} size="sm" variant="secondary">
              Try again
            </Button>
          }
          detail={error}
          headline="This may be out of date: the last read failed."
          variant="warn"
        />
      )}
      {suites.map((suite) => {
        const wait = waiting.find((each) => each.suite === suite.id);
        return (
          <SuiteView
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
            onStart={onStart}
            onStopWaiting={onStopWaiting}
            problem={problems[suite.id] ?? null}
            suite={suite}
            waiting={wait !== undefined}
          />
        );
      })}
    </div>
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
  // Every installed worker and what it needs, shown once read; a failed read shows nothing of it.
  const declared = Option.getOrUndefined(
    AsyncResult.value(useAtomValue(installed))
  );
  const refresh = useAtomRefresh(shown);
  const [{ waiting }, dispatch] = useAtom(waitState);
  const problems = useAtomValue(suiteProblems);
  // Why each web suite's sign-in cannot start now; until read, every row offers its sign-in.
  const notReady = Option.getOrUndefined(
    AsyncResult.value(useAtomValue(cannotStart))
  );
  const pressContinue = useAtomSet(continueSignIn);
  const announcement = useAtomValue(said);
  const start = useAtomSet(startSignIn);
  const save = useAtomSet(saveApp);
  const link = useAtomSet(linkKeyHere);
  const giveOne = useAtomSet(giveInput);
  const forgetOne = useAtomSet(forgetInput);
  const give = useMemo<Give>(
    () => ({
      field: secretField,
      // A pasted key, an input's reference or a file's bytes go in a holder the call empties, as
      // an app's secret does, so the atom keeps nothing of them.
      linkKey: (suite, { key, ...given }) => {
        const service = suite.keyHere?.service ?? suite.id;
        link(
          key === undefined
            ? { ...given, service, suite }
            : { ...given, key: pastedOnce(key), service, suite }
        );
      },
      giveInput: (suite, account, input, { fileBase64, secret }) => {
        const given: Mutable<InputGiven> = {
          account,
          input: input.name,
          label: input.label,
          service: input.service,
          suite,
        };
        if (fileBase64 !== undefined) {
          given.fileBase64 = pastedOnce(fileBase64);
        }
        if (secret !== undefined) {
          given.secret = pastedOnce(secret);
        }
        giveOne(given);
      },
      forgetInput: (suite, account, input) => {
        forgetOne({
          account,
          input: input.name,
          label: input.label,
          service: input.service,
          suite,
        });
      },
      saveApp: (suite, { secret, ...app }) => {
        // The secret goes in a holder the call empties, so the atom keeps nothing of it.
        save(
          secret === undefined
            ? { ...app, suite }
            : { ...app, secret: pastedOnce(secret), suite }
        );
      },
    }),
    [forgetOne, giveOne, link, save, secretField]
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
      label: (suite, account, labels) => {
        label({ account, labels, suite });
      },
      makeDefault: (suite, account) => {
        setDefault({ account, suite });
      },
      remove: (suite, account) => {
        remove({ account, suite });
      },
      rename: (suite, account, to) => {
        rename({ account, suite, to });
      },
    }),
    [bringIn, check, label, remove, rename, setDefault]
  );

  const onStart = useCallback<Start>(
    (suite, action) => {
      // A web account's sign-in opens in iii's Browser panel: no tab is opened for it.
      start(
        webSignInOf(suite, action) === undefined
          ? { action, browser: openedNow(), panels, suite }
          : { action, panels, suite }
      );
    },
    [panels, start]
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
    <PageShell className="connect-ui-shell">
      <PageHeader
        description="Outside services your workers act as"
        icon={<Plug />}
        onClose={onRequestClose}
        title="Connections"
      />
      <PageMain className="connect-ui-main">
        <div className="connect-ui-content">
          <Body
            data={data}
            error={error}
            onStart={onStart}
            give={give}
            manage={manage}
            notReady={notReady}
            onContinue={onContinue}
            onStopWaiting={onStopWaiting}
            problems={problems}
            refresh={refresh}
            waiting={waiting}
          />
          <McpClientsView />
          {declared !== undefined && (
            <InstalledView installed={installedOf(declared)} />
          )}
        </div>
      </PageMain>
      <LiveRegion announcement={announcement} />
    </PageShell>
  );
};
