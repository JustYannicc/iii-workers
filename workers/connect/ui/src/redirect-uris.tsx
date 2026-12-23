import type { AppControls } from "./app-needed.tsx";
import { GetIt } from "./get-it.tsx";
import { QUIET } from "./look.ts";
import type { AppRedirects, SuiteRow } from "./suites.ts";

type CopyControl = AppControls["Copy"];

/** The one address a sign-in sends, to copy into the app at the service. */
export const RedirectUris = ({
  app,
  Copy,
}: {
  app: AppRedirects;
  Copy: CopyControl;
}) => (
  <div className="flex min-w-0 flex-col gap-2">
    <dl className="flex min-w-0 flex-col gap-1">
      <dt className="text-sm font-medium">Redirect address to add</dt>
      <dd className="bg-muted flex min-w-0 items-center gap-2 rounded-lg px-2.5 py-1.5">
        <code className="min-w-0 flex-1 font-mono text-xs [overflow-wrap:anywhere] select-all">
          {app.redirect}
        </code>
        {Copy !== undefined && (
          <Copy label="Copy the redirect address" value={app.redirect} />
        )}
      </dd>
    </dl>
    {app.from?.how === undefined && (
      <p className={QUIET}>
        Add it to your app&apos;s allowed redirect or callback URLs.
      </p>
    )}
    <GetIt
      from={app.from}
      has={app.saved === true}
      what={app.saved === true ? "your app" : "the app"}
    />
  </div>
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
