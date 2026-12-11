// The "Accounts" page: every service a running worker offers, by the sign-in it shares, with each
// account and its state. Connect, Reconnect and Turn on open connect's published sign-in in a new
// tab; the page reads again when connect says an account changed, so closing that tab brings the
// person back here with the result already shown.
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
import type {
  Host,
  LiveAnnouncement,
  PageRenderProps,
} from "@iii-dev/console-ui";
import { errorMessage } from "@iii-dev/console-ui/format";
import { useWorkerLive } from "@iii-dev/console-ui/hooks";
import { Plug } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import type { ReactNode } from "react";

import { CHANGES, connectApi } from "./api.ts";
import { openSignIn } from "./sign-in-tab.ts";
import type { Opener } from "./sign-in-tab.ts";
import { SuiteView } from "./suite-view.tsx";
import type { Start } from "./suite-view.tsx";
import { suitesOf } from "./suites.ts";
import type { SuiteRow } from "./suites.ts";
import type { Snapshot } from "./types.ts";
import { accountOf, noWaits, waits } from "./waiting.ts";
import type { Waiting } from "./waiting.ts";

/** This tab's window, as the sign-in opener needs it. */
const browser: Opener = {
  get host() {
    return window.location.hostname;
  },
  open: (url, target) => window.open(url, target),
};

const useAnnouncer = () => {
  const [announcement, setAnnouncement] = useState<LiveAnnouncement | null>(
    null
  );
  const announce = useCallback(
    (text: string, urgency: LiveAnnouncement["urgency"] = "polite") => {
      setAnnouncement((previous) => ({
        seq: (previous?.seq ?? 0) + 1,
        text,
        urgency,
      }));
    },
    []
  );
  return { announce, announcement };
};

const Body = ({
  data,
  error,
  refresh,
  waiting,
  problems,
  onStart,
  onStopWaiting,
}: {
  data: Snapshot | null;
  error: string | null;
  refresh: () => void;
  waiting: readonly Waiting[];
  problems: Readonly<Record<string, string>>;
  onStart: Start;
  onStopWaiting: (suite: SuiteRow) => void;
}): ReactNode => {
  const suites = useMemo(
    () => (data === null ? [] : suitesOf(data.services, data.accounts)),
    [data]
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
        description="No running worker offers a service to connect. Start a service worker, such as todoist, and it shows here."
        icon={Plug}
        title="Nothing to connect yet"
      />
    );
  }
  return (
    <div className="connect-ui-suites">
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
      {suites.map((suite) => (
        <SuiteView
          key={suite.id}
          onStart={onStart}
          onStopWaiting={onStopWaiting}
          problem={problems[suite.id] ?? null}
          suite={suite}
          waiting={waiting.some((each) => each.suite === suite.id)}
        />
      ))}
    </div>
  );
};

export const AccountsPage = ({
  host,
  onRequestClose,
}: PageRenderProps & { host: Host }) => {
  const api = useMemo(() => connectApi(host.iii), [host.iii]);
  const { data, error, refresh } = useWorkerLive({
    fetch: api.read,
    handlerId: "iii::connect-ui::accounts",
    iii: host.iii,
    sources: CHANGES,
  });
  const { announce, announcement } = useAnnouncer();
  const [{ said, waiting }, dispatch] = useReducer(waits, noWaits);
  const [problems, setProblems] = useState<Readonly<Record<string, string>>>(
    {}
  );

  // Connect says an account changed: a sign-in waited for may be over.
  useEffect(
    () =>
      api.watch((event) => {
        dispatch({ event, type: "event" });
      }),
    [api]
  );
  useEffect(() => {
    if (said !== null) {
      announce(said.text);
    }
  }, [announce, said]);

  // One sign-in at a time per suite: a second click while the first opens does nothing.
  const opening = useRef(new Set<string>());
  const onStart = useCallback<Start>(
    (suite, action) => {
      if (opening.current.has(suite.id)) {
        return;
      }
      opening.current.add(suite.id);
      setProblems(({ [suite.id]: _, ...rest }) => rest);
      // Waiting from the click on, so an event that comes before the tab is on its way counts.
      dispatch({
        entry: { name: suite.name, suite: suite.id, ...accountOf(action) },
        type: "start",
      });
      const opened = async () => {
        try {
          const account = await openSignIn(action, api, browser);
          if (account !== undefined) {
            dispatch({ account, suite: suite.id, type: "name" });
          }
          announce(`The ${suite.name} sign-in opened in a new tab.`);
        } catch (error_) {
          const message = errorMessage(error_);
          dispatch({ suite: suite.id, type: "stop" });
          setProblems((current) => ({ ...current, [suite.id]: message }));
        } finally {
          opening.current.delete(suite.id);
        }
      };
      // Every failure is handled inside; nothing is left to reject.
      opened().catch(() => null);
    },
    [announce, api]
  );

  const onStopWaiting = useCallback((suite: SuiteRow) => {
    dispatch({ suite: suite.id, type: "stop" });
  }, []);

  return (
    <PageShell className="connect-ui-shell">
      <PageHeader
        description="Outside services your workers act as"
        icon={<Plug />}
        onClose={onRequestClose}
        title="Accounts"
      />
      <PageMain className="connect-ui-main">
        <div className="connect-ui-content">
          <Body
            data={data}
            error={error}
            onStart={onStart}
            onStopWaiting={onStopWaiting}
            problems={problems}
            refresh={refresh}
            waiting={waiting}
          />
        </div>
      </PageMain>
      <LiveRegion announcement={announcement} />
    </PageShell>
  );
};
