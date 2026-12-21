import type { AppControls } from "./app-needed.tsx";
import { GetIt } from "./get-it.tsx";
import { QUIET } from "./look.ts";
import type { AppRedirects, SuiteRow } from "./suites.ts";

type CopyControl = AppControls["Copy"];

const copyLabels = {
  Now: "Copy the redirect address",
  "After the move": "Copy the planned redirect address",
};

const Address = ({
  label,
  note,
  uri,
  Copy,
}: {
  label: keyof typeof copyLabels | "Sign-in address at setup";
  note?: string;
  uri: string;
  Copy?: CopyControl;
}) => (
  <div className="flex min-w-0 flex-col gap-1">
    <dt className="text-sm font-medium">{label}</dt>
    <dd className="bg-muted flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5">
      <code className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere] select-all">
        {uri}
      </code>
      {Copy !== undefined && label !== "Sign-in address at setup" && (
        <Copy label={copyLabels[label]} value={uri} />
      )}
    </dd>
    {note !== undefined && <dd className={QUIET}>{note}</dd>}
  </div>
);

export const RedirectUris = ({
  app,
  Copy,
}: {
  app: AppRedirects;
  Copy: CopyControl;
}) => (
  <div className="flex min-w-0 flex-col gap-2">
    <p className="text-sm font-medium">Redirect URI to add</p>
    <dl className="flex min-w-0 flex-col gap-2">
      {app.next === undefined ? (
        <Address label="Now" uri={app.redirect} Copy={Copy} />
      ) : (
        <Address label="After the move" uri={app.next} Copy={Copy} />
      )}
    </dl>
    {app.from?.how === undefined && (
      <p className={QUIET}>
        Add it to your app&apos;s allowed redirect or callback URLs.
      </p>
    )}
    <GetIt from={app.from} what="the app" />
    {app.next !== undefined && (
      <p className="text-sm">
        Sign-ins still use a different address. Wait until the new address is
        reachable and the switch is complete before signing in.
      </p>
    )}
  </div>
);

export const RedirectHistory = ({
  app,
  showCurrent = false,
}: {
  app: AppRedirects;
  showCurrent?: boolean;
}) => {
  const moving = showCurrent && app.next !== undefined;
  if (!moving && app.recorded === undefined) {
    return null;
  }
  return (
    <details className="min-w-0">
      <summary className={QUIET}>Sign-in address history</summary>
      <dl className="flex min-w-0 flex-col gap-2">
        {moving && <Address label="Now" uri={app.redirect} />}
        {app.recorded !== undefined && (
          <Address
            label="Sign-in address at setup"
            uri={app.recorded}
            note={
              app.changed === true
                ? "The sign-in address has since changed. If the app already allows the address under Redirect URI to add, no edit is needed."
                : "Check the app settings to see which addresses it allows."
            }
          />
        )}
      </dl>
    </details>
  );
};

export const RedirectRow = ({
  suite,
  Copy,
}: {
  suite: SuiteRow;
  Copy: CopyControl;
}) => {
  const app = suite.needsApp ?? suite.givenApp ?? suite.newApp;
  return app === undefined ? null : (
    <div className="min-w-0 pb-4 @md:pl-13">
      <RedirectUris app={app} Copy={Copy} />
      <RedirectHistory app={app} showCurrent />
    </div>
  );
};
