import type { AppControls } from "./app-needed.tsx";
import { GetIt } from "./get-it.tsx";
import { QUIET } from "./look.ts";
import type { AppRedirects, SuiteRow } from "./suites.ts";

type CopyControl = AppControls["Copy"];

const copyLabels = {
  Now: "Copy the redirect address",
  "After the move": "Copy the planned redirect address",
  "Recorded when set up": "Copy the recorded redirect address",
  "Recorded when given to Connect": "Copy the recorded redirect address",
};

const Address = ({
  label,
  uri,
  Copy,
}: {
  label: keyof typeof copyLabels;
  uri: string;
  Copy: CopyControl;
}) => (
  <div className="flex min-w-0 flex-col gap-1">
    <dt className="text-sm font-medium">{label}</dt>
    <dd className="bg-muted flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5">
      <code className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere] select-all">
        {uri}
      </code>
      {Copy !== undefined && <Copy label={copyLabels[label]} value={uri} />}
    </dd>
    {label === "Recorded when set up" && (
      <dd className={QUIET}>
        Recorded when this app was given to Connect. Check the app to see which
        addresses it allows.
      </dd>
    )}
  </div>
);

export const RedirectUris = ({
  app,
  editing = false,
  Copy,
}: {
  editing?: boolean;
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
      <>
        <p className="text-sm">
          Sign-ins still use the address below. Wait until the new address is
          reachable and Connect has switched to it before signing in.
        </p>
        <dl>
          <Address label="Now" uri={app.redirect} Copy={Copy} />
        </dl>
      </>
    )}
    {app.changed === true && (
      <p className="text-sm">
        The redirect URI has changed since setup. Check the allowed addresses on
        this client.
      </p>
    )}
    {app.recorded !== undefined && (
      <dl>
        <RecordedRedirect app={app} Copy={Copy} named={editing} />
      </dl>
    )}
  </div>
);

export const RecordedRedirect = ({
  app,
  Copy,
  named = true,
}: {
  app: AppRedirects;
  Copy: CopyControl;
  named?: boolean;
}) =>
  app.recorded === undefined ? null : (
    <Address
      label={named ? "Recorded when given to Connect" : "Recorded when set up"}
      uri={app.recorded}
      Copy={Copy}
    />
  );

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
    </div>
  );
};
