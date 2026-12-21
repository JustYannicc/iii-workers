// An app with no sign-in here. Its requirements alone can't say whether a key works.
import { ConnectionRow } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useAtom, useAtomValue } from "iii-effect-ui/react";

import { settingsOf } from "./app-settings.ts";
import { ConnectionLogo } from "./connection-logo.tsx";
import { QUIET } from "./look.ts";
import type { Look } from "./look.ts";
import type { Installation } from "./page-lists.ts";
import { installationName } from "./service-list.ts";
import { installed, checkInstalledVault } from "./state.ts";

const needLine = (
  need: Installation["needs"][number],
  name: string
): string => {
  if (need === "sign_in_by_hand") {
    return `Sign in by hand on the ${name} page.`;
  }
  if (need === "account") {
    return `${name} is installed. Its app must provide account authorization before you can sign in here.`;
  }
  return "env" in need.key
    ? "Its key is set on the machine it runs on."
    : `Set the key in ${name} settings.`;
};

const appLook = ({ needs, status }: Installation): Look => {
  if (status !== undefined) {
    if (status.state === "working") {
      return { status: "connected" };
    }
    return status.state === "needs_attention"
      ? { label: "Needs attention", status: "error" }
      : { label: "Can't check", status: "disconnected" };
  }
  if (needs.includes("sign_in_by_hand")) {
    return { label: "Sign in by hand", status: "disconnected" };
  }
  if (needs.includes("account")) {
    return { label: "Sign-in unavailable", status: "disconnected" };
  }
  return {
    label: needs.length === 0 ? "No connection needed" : "Needs a key",
    status: "disconnected",
  };
};

// 1Password authenticates the owner on its own site. The service account
// belongs to the server. Opening the site never changes the row's status.
const SERVICE_ACCOUNTS =
  "https://start.1password.com/developer-tools/infrastructure-secrets/serviceaccount/";

const CheckAvailability = ({ needsAccess }: { needsAccess: boolean }) => {
  const label = needsAccess ? "Sign in to 1Password" : "Manage access";
  const [check, request] = useAtom(checkInstalledVault);
  const listing = useAtomValue(installed);
  const checking = listing.waiting || check.waiting;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        nativeButton={false}
        render={
          <a
            aria-label={label}
            href={SERVICE_ACCOUNTS}
            target="_blank"
            rel="noopener noreferrer"
          />
        }
      >
        {label}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={checking}
        onClick={() => {
          request(undefined);
        }}
      >
        {checking ? "Checking…" : "Check now"}
      </Button>
      {!checking && AsyncResult.isSuccess(check) && !check.value && (
        <output className={QUIET}>
          The status check failed. Showing the last reported status.
        </output>
      )}
    </>
  );
};

export const AppConnection = ({ app }: { app: Installation }) => {
  const name = installationName(app);
  const look = appLook(app);
  const lines = new Set(app.needs.map((need) => needLine(need, name)));
  if (app.needs.includes("sign_in_by_hand")) {
    lines.delete(needLine("account", name));
  }
  const settings = settingsOf(app);
  return (
    <ConnectionRow
      className="pt-4 pb-3"
      actions={
        <>
          {app.worker === "onepassword" && app.status !== undefined && (
            <CheckAvailability needsAccess={look.status === "error"} />
          )}
          {settings !== undefined && (
            <Button
              size="sm"
              variant="outline"
              nativeButton={false}
              render={
                <a href={settings} aria-label={`Open ${name} settings`} />
              }
            >
              Open settings
            </Button>
          )}
        </>
      }
      logo={
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
          <ConnectionLogo decorative service={app.worker} size={24} />
        </span>
      }
      name={<h3 className="inline text-sm font-medium">{name}</h3>}
      status={look.status}
      statusLabel={look.label ?? "Connected"}
    >
      {app.status === undefined
        ? [...lines].map((line) => (
            <p className={QUIET} key={line}>
              {line}
            </p>
          ))
        : app.status.said !== undefined && (
            <p className={QUIET}>{app.status.said}</p>
          )}
      {app.worker === "onepassword" && look.status === "error" && (
        <p className={QUIET}>
          Access requires a service account set up by the server owner. After
          setup or renewal, choose Check now.
        </p>
      )}
    </ConnectionRow>
  );
};
