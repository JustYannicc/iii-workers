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
  // Only the worker sees its keys, so the row says where they are, not that one is missing.
  return "env" in need.key
    ? "Its key is on the server. This page can't see whether it is set."
    : `Its key is in ${name}'s settings. This page can't see whether it is set.`;
};

/** What the row tells: a key on the server goes unsaid beside one the person sets in the settings. */
const shownNeeds = ({ needs }: Installation): Installation["needs"] => {
  const keys = needs.filter(
    (need) => need !== "account" && need !== "sign_in_by_hand"
  );
  if (!keys.some((need) => "setting" in need.key)) {
    return needs;
  }
  const onServer = new Set<Installation["needs"][number]>(
    keys.filter((need) => "env" in need.key)
  );
  return needs.filter((need) => !onServer.has(need));
};

const appLook = ({ needs, status }: Installation): Look => {
  if (status !== undefined) {
    if (status.state === "working") {
      return { status: "connected" };
    }
    if (status.down === "own_server") {
      return { label: "Down on your server", status: "error" };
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
    label: needs.length === 0 ? "No connection needed" : "Not checked",
    status: "disconnected",
  };
};

// 1Password authenticates the owner on its own site. The service account or
// Connect server belongs to the server. Opening the site never changes the
// row's status.
const DEVELOPER_TOOLS = "https://start.1password.com/developer-tools";

/** What the link to 1Password is for; none while the fault is on the person's own server. */
const accessLabel = ({ status }: Installation) => {
  if (status?.down === "own_server") {
    return;
  }
  return status?.state === "needs_attention"
    ? "Sign in to 1Password"
    : "Manage access";
};

const CheckAvailability = ({ label }: { label: string | undefined }) => {
  const [check, request] = useAtom(checkInstalledVault);
  const listing = useAtomValue(installed);
  const checking = listing.waiting || check.waiting;
  return (
    <>
      {label !== undefined && (
        <Button
          size="sm"
          variant="outline"
          nativeButton={false}
          render={
            <a
              aria-label={label}
              href={DEVELOPER_TOOLS}
              target="_blank"
              rel="noopener noreferrer"
            />
          }
        >
          {label}
        </Button>
      )}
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
  const lines = new Set(shownNeeds(app).map((need) => needLine(need, name)));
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
            <CheckAvailability label={accessLabel(app)} />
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
          <ConnectionLogo
            decorative
            name={name}
            service={app.worker}
            size={24}
          />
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
      {app.worker === "onepassword" &&
        app.status?.state === "needs_attention" && (
          <p className={QUIET}>Once that is done, choose Check now.</p>
        )}
    </ConnectionRow>
  );
};
