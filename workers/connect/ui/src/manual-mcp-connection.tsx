import { ConnectionRow } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import { useAtom } from "iii-effect-ui/react";
import { useState } from "react";
import { ServiceLogo } from "service-logos/react";

import { GENERIC, SaidHere } from "./failure-words.ts";
import { QUIET } from "./look.ts";
import type { OpenTab } from "./mcp-account-actions.ts";
import { openInTab } from "./mcp-accounts.ts";
import type { ManualAccount } from "./mcp-accounts.ts";
import type { ServiceRow } from "./service-list.ts";
import type { Panels } from "./sign-in-tab.ts";
import { manageMcpAccount } from "./state.ts";

type Action = ManualAccount["actions"][number];

const METHODS: Record<ManualAccount["auth"], string> = {
  bearer: "Uses a saved token",
  client_credentials: "Uses a saved ID and secret",
  header: "Uses a saved key",
  oauth: "You sign in to it in your browser",
};

const BLOCKED: Record<NonNullable<ManualAccount["blocked"]>, string> = {
  cant_check: "Can't check this right now. Try again in a moment.",
  conflict: "Two connections use this name. Rename one of them.",
  guard_missing: "You can't sign in here yet.",
  unsupported: "This can't be managed here yet.",
};

const statusOf = (account: ManualAccount) => {
  if (account.blocked === "conflict") {
    return "Name conflict";
  }
  if (account.pending) {
    return "Sign-in in progress";
  }
  if (account.state === "sign_in_again") {
    return account.auth === "oauth" ? "Needs sign-in" : "Check credentials";
  }
  const states = {
    config_error: "Check settings",
    connected: "Connected",
    connecting: "Connecting",
    disabled: "Turned off",
    not_listed: "Not set up",
    remove_and_add: "Settings changed",
    unapproved: "Needs approval",
    unavailable: "Unavailable",
    unknown: "Can't check",
  };
  return states[account.state];
};

const labelFor = (action: Action, account: ManualAccount) => {
  if (action === "sign_out") {
    return "Sign out";
  }
  if (action === "reconnect") {
    return "Reconnect";
  }
  return account.state === "connected" ? "Sign in again" : "Connect";
};

const guidance = (account: ManualAccount, panels: Panels | undefined) => {
  if (account.blocked === "unsupported" && panels !== undefined) {
    return `${BLOCKED.unsupported} Open its settings to change it.`;
  }
  if (account.blocked !== undefined) {
    return BLOCKED[account.blocked];
  }
  if (!account.approved) {
    return panels === undefined
      ? "It has to be approved before it can connect."
      : "Approve it in its settings before connecting.";
  }
  if (account.pending && account.actions.includes("sign_out")) {
    return "Sign out cancels the pending sign-in and ends any current session.";
  }
  if (
    account.actions.includes("reconnect") &&
    account.actions.includes("sign_in")
  ) {
    return "Reconnect retries with the saved sign-in.";
  }
  return null;
};

// Refresh can move a failed action out of the selected tab before the call settles.
// Keep its explanation on the page until the next attempt or dismissal.
export const useMcpProblems = () => {
  const [messages, setMessages] = useState<ReadonlyMap<string, string>>(
    new Map()
  );
  const report = (server: string, message?: string) => {
    setMessages((before) => {
      const next = new Map(before);
      if (message === undefined) {
        next.delete(server);
      } else {
        next.set(server, message);
      }
      return next;
    });
  };
  const renderError = (server: string) => {
    const message = messages.get(server);
    return message === undefined ? null : (
      <div className="flex flex-wrap items-center gap-2" key={server}>
        <p className="text-destructive text-sm" role="alert">
          {server} · {message}
        </p>
        <Button
          aria-label={`Dismiss error for ${server}`}
          onClick={() => {
            report(server);
          }}
          size="sm"
          variant="outline"
        >
          Dismiss
        </Button>
      </div>
    );
  };
  const renderMissing = (visible: readonly ServiceRow[]) =>
    [...messages.keys()].map((server) =>
      visible.some(({ mcp }) =>
        mcp.some(({ manual }) => manual?.server === server)
      )
        ? null
        : renderError(server)
    );
  return { messages, report, renderError, renderMissing };
};

// mcp-client's own page owns edits and approval. No click here may replace an entry.
export const ManualMcpConnection = ({
  account,
  name,
  openTab,
  panels,
  openingSettings,
  problems,
}: {
  account: ManualAccount;
  name: string;
  openTab: OpenTab;
  panels: Panels | undefined;
  openingSettings: () => void;
  problems: ReturnType<typeof useMcpProblems>;
}) => {
  const { auth, server, revision } = account;
  const [request, manage] = useAtom(manageMcpAccount(server), {
    mode: "promise",
  });
  const run = async (action: Action) => {
    problems.report(server);
    try {
      if (action === "sign_in") {
        await openInTab(openTab(), async () => {
          const reply = await manage({ action, revision });
          if (reply.authorize_url === undefined || reply.authorize_url === "") {
            throw new SaidHere({
              message:
                "The sign-in couldn't be started. Try again in a moment.",
            });
          }
          return reply.authorize_url;
        });
        return;
      }
      await manage({ action, revision });
    } catch (error_) {
      problems.report(
        server,
        error_ instanceof SaidHere ? error_.message : GENERIC
      );
    }
  };
  const connected = account.state === "connected";
  const help = guidance(account, panels);
  return (
    <ConnectionRow
      className="[&>div:last-child]:max-w-full"
      logo={
        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
          <ServiceLogo decorative service="mcp-client" size={24} />
        </span>
      }
      name={<h3 className="inline text-sm font-medium">{name}</h3>}
      status={connected ? "connected" : "disconnected"}
      statusLabel={statusOf(account)}
      description={METHODS[auth]}
      actions={
        <>
          {account.actions.map((action) => {
            const label = labelFor(action, account);
            return (
              <Button
                key={action}
                disabled={request.waiting}
                aria-label={`${label} ${server}`}
                onClick={() => {
                  void run(action);
                }}
                size="sm"
                variant={
                  action === "sign_in" && !connected ? "default" : "outline"
                }
              >
                {label}
              </Button>
            );
          })}
          {panels !== undefined && (
            <Button
              aria-label={`Open settings for ${server}`}
              disabled={request.waiting}
              onClick={() => {
                openingSettings();
                panels.open({
                  pageId: "mcp-client-servers",
                  context: { server },
                });
              }}
              size="sm"
              variant="outline"
            >
              Settings
            </Button>
          )}
        </>
      }
    >
      {help !== null && <p className={QUIET}>{help}</p>}
      {panels === undefined && (
        <p className={QUIET}>
          Change the settings for {server} on this console&apos;s MCP page.
        </p>
      )}
      {problems.renderError(server)}
    </ConnectionRow>
  );
};
