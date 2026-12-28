// The page's second view: every OAuth app of every service, to see, edit and remove. The accounts stay
// drawn behind it, so a sign-in that waits there and what was searched for are not lost.
import { Dialog } from "console-blocks/dialog";
import { Button } from "console-blocks/ui/button";
import { Card, CardContent } from "console-blocks/ui/card";
import { useCallback, useState } from "react";
import type { ReactNode } from "react";

import type { Give } from "../actions.ts";
import { QUIET } from "../look.ts";
import { SuiteLogo } from "../suite-logo.tsx";
import type { SuiteRow } from "../suites.ts";
import { Said } from "./app-form.tsx";
import { AppsList } from "./apps-list.tsx";
import { EditApp } from "./edit-app.tsx";
import { appsFrom, serviceFrom } from "./from-rows.ts";
import type { App } from "./service.ts";

type Problems = Readonly<Record<string, string>>;

/** The services whose apps a person gives: those that have one first. */
const withApps = (suites: readonly SuiteRow[]): readonly SuiteRow[] =>
  suites
    .flatMap((suite) => [suite, ...(suite.otherWays ?? [])])
    .filter(
      ({ clients, needsApp, notYet }) =>
        clients !== undefined ||
        (needsApp !== undefined && notYet === undefined)
    )
    .toSorted(
      (a, b) =>
        Number(b.clients !== undefined) - Number(a.clients !== undefined)
    );

const RemoveApp = ({
  app,
  give,
  onClose,
  suite,
}: {
  readonly app: App;
  readonly give: Give;
  readonly onClose: () => void;
  readonly suite: SuiteRow;
}) => (
  <Dialog
    footer={
      <>
        <Button onClick={onClose} variant="ghost">
          Cancel
        </Button>
        <Button
          onClick={() => {
            void give.removeApp(suite, app.ref);
            onClose();
          }}
          variant="destructive"
        >
          Remove
        </Button>
      </>
    }
    logo={<SuiteLogo suite={suite} />}
    onClose={onClose}
    open
    title={`Remove ${app.name}?`}
  >
    <p>
      It goes from this list. The app stays at {suite.name}
      {app.noSecret === true || app.needsNoSecret === true
        ? "."
        : ", and its secret stays saved on this server."}
    </p>
  </Dialog>
);

interface Asked {
  readonly app?: string;
  readonly removes?: true;
  readonly suite: string;
}

const Apps = ({
  give,
  locked,
  problems,
  suites,
}: {
  readonly give: Give;
  readonly locked: boolean;
  readonly problems: Problems;
  readonly suites: readonly SuiteRow[];
}) => {
  const [asked, setAsked] = useState<Asked>();
  /** The service whose app was removed last: why that failed is said here. */
  const [removed, setRemoved] = useState<string>();
  const byId = new Map(suites.map((suite) => [suite.id, suite]));
  const suite = asked === undefined ? undefined : byId.get(asked.suite);
  const app =
    suite === undefined
      ? undefined
      : appsFrom(suite).find(({ ref }) => ref === asked?.app);
  const close = useCallback(() => {
    setAsked(undefined);
  }, []);
  return (
    <Card>
      <CardContent>
        <Said said={removed === undefined ? undefined : problems[removed]} />
        <AppsList
          apps={suites.flatMap(appsFrom)}
          locked={locked}
          logos={
            new Map(
              suites.map((each) => [
                each.id,
                <SuiteLogo key={each.id} suite={each} />,
              ])
            )
          }
          onAdd={({ id }) => {
            setRemoved(undefined);
            setAsked({ suite: id });
          }}
          onEdit={({ id }, { ref }) => {
            setRemoved(undefined);
            setAsked({ app: ref, suite: id });
          }}
          onRemove={({ id }, { ref }) => {
            setAsked({ app: ref, removes: true, suite: id });
          }}
          services={suites.map((each) => serviceFrom(each))}
        />
      </CardContent>
      {suite !== undefined && asked?.removes === true && app !== undefined && (
        <RemoveApp
          app={app}
          give={give}
          onClose={() => {
            setRemoved(suite.id);
            close();
          }}
          suite={suite}
        />
      )}
      {suite !== undefined && asked?.removes !== true && (
        <EditApp
          editing={asked?.app}
          give={give}
          key={`${suite.id} ${asked?.app ?? ""}`}
          onClose={close}
          problem={problems[suite.id]}
          suite={suite}
        />
      )}
    </Card>
  );
};

const VIEWS = [
  { label: "Accounts", value: "accounts" },
  { label: "OAuth apps", value: "apps" },
] as const;

/** The accounts, and beside them the apps they sign in through. */
export const AccountsAndApps = ({
  children,
  give,
  locked,
  problems,
  suites: all,
  target,
}: {
  /** The accounts. */
  readonly children: ReactNode;
  readonly give: Give;
  /** Whether the lists are not this visit's yet. */
  readonly locked: boolean;
  readonly problems: Problems;
  readonly suites: readonly SuiteRow[];
  /** What the console opened the page at last: an account, never an app. */
  readonly target: number | undefined;
}) => {
  const [view, setView] = useState<(typeof VIEWS)[number]["value"]>("accounts");
  const [shownAt, setShownAt] = useState(target);
  if (shownAt !== target) {
    setShownAt(target);
    setView("accounts");
  }
  const suites = withApps(all);
  const shown = suites.length === 0 ? "accounts" : view;
  return (
    <>
      {suites.length > 0 && (
        <fieldset aria-label="Show" className="flex gap-1">
          {VIEWS.map(({ label, value }) => (
            <Button
              aria-pressed={shown === value}
              key={value}
              onClick={() => {
                setView(value);
              }}
              size="sm"
              variant={shown === value ? "secondary" : "ghost"}
            >
              {label}
            </Button>
          ))}
        </fieldset>
      )}
      <div hidden={shown !== "accounts"}>
        {children}
        <p className={QUIET}>
          See Claude and Codex subscription limits in{" "}
          <a className="underline" href="#/gateway-models">
            Models
          </a>
          .
        </p>
      </div>
      {shown === "apps" && (
        <Apps give={give} locked={locked} problems={problems} suites={suites} />
      )}
    </>
  );
};
