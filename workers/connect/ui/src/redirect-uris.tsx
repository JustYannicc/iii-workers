import type { AppControls } from "./app-needed.tsx";
import { GetIt } from "./get-it.tsx";
import { QUIET } from "./look.ts";
import type { AppRedirects, SuiteRow } from "./suites.ts";

type CopyControl = AppControls["Copy"];

const copyLabels = {
  Now: "Copy the redirect address",
  "After the move": "Copy the planned redirect address",
  "Sign-in address at setup": "Copy the recorded redirect address",
};

const Address = ({
  label,
  note,
  uri,
  Copy,
}: {
  label: keyof typeof copyLabels;
  note?: string;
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
    {app.recorded !== undefined && (
      <dl>
        <RecordedRedirect app={app} Copy={Copy} />
      </dl>
    )}
  </div>
);

export const RecordedRedirect = ({
  app,
  Copy,
}: {
  app: AppRedirects;
  Copy: CopyControl;
}) =>
  app.recorded === undefined ? null : (
    <Address
      label="Sign-in address at setup"
      uri={app.recorded}
      Copy={Copy}
      note={
        app.changed === true
          ? "The sign-in address has since changed. If the app already allows the new address, no edit is needed."
          : "Check the app settings to see which addresses it allows."
      }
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
