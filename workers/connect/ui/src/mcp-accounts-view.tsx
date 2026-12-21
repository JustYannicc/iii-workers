// An MCP server whose accounts are mcp-client entries, as one service on the page: each account
// by its label and state, with Sign in again, Sign out and Remove (asked once) for one added here,
// nothing for one set up by hand in mcp-client; a label field to add one, whose sign-in opens in a
// new tab; and why accounts can't be added now, when they can't. Only connect's own functions.
import type { useConfirm } from "@iii-dev/console-ui";
import { ConnectionRow } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { useAtomSet } from "iii-effect-ui/react";
import { useId, useState } from "react";
import type { ReactNode, SubmitEvent } from "react";
import { ServiceLogo } from "service-logos/react";

import { GENERIC, SaidHere } from "./failure-words.ts";
import { QUIET } from "./look.ts";
import {
  actsOn,
  LABEL_RULE,
  labelOf,
  openInTab,
  stateWords,
  waitingFor,
} from "./mcp-accounts.ts";
import type { McpAccountRow, McpRow, McpServiceShown } from "./mcp-accounts.ts";
import { AgentAccess } from "./mcp-grants-view.tsx";
import type { Opener } from "./sign-in-tab.ts";
import {
  addMcpAccount,
  removeMcpAccount,
  signInMcpAccount,
  signOutMcpAccount,
} from "./state.ts";

/** What a click did, or why it did not, said under the form. */
interface Said {
  readonly failed: boolean;
  readonly text: string;
}

/**
 * The tab a click opens, inside the click itself so no popup blocker stops it: the page passes the
 * real window; tests a stand-in.
 */
export type OpenTab = () => Opener;

const AccountItem = ({
  children,
  row,
  busy,
  canSignIn,
  onSignIn,
  onSignOut,
  onRemove,
}: {
  children: ReactNode;
  row: McpAccountRow;
  busy: boolean;
  canSignIn: boolean;
  onSignIn: () => void;
  onSignOut: () => void;
  onRemove: () => void;
}) => (
  <li className="flex flex-wrap items-center gap-3 p-3">
    <span className="flex min-w-0 flex-1 flex-col">
      <span className="text-sm font-medium [overflow-wrap:anywhere]">
        {row.label}
      </span>
      <span className={QUIET}>{stateWords(row)}</span>
    </span>
    {actsOn(row) && (
      <span className="flex flex-wrap gap-2">
        <Button
          aria-label={`Sign in again to ${row.label}`}
          disabled={busy || !canSignIn || row.state === "remove_and_add"}
          onClick={onSignIn}
          size="sm"
          variant={row.state === "sign_in_again" ? "default" : "outline"}
        >
          Sign in again
        </Button>
        <Button
          aria-label={`Sign out of ${row.label}`}
          disabled={busy || row.state === "remove_and_add"}
          onClick={onSignOut}
          size="sm"
          variant="outline"
        >
          Sign out
        </Button>
        <Button
          aria-label={`Remove ${row.label}`}
          disabled={busy}
          onClick={onRemove}
          size="sm"
          variant="outline"
        >
          Remove
        </Button>
      </span>
    )}
    {children}
  </li>
);

/** How the page asks once before a removal: the console's confirm. */
export type Confirm = ReturnType<typeof useConfirm>["confirm"];

export const McpAccountsCard = ({
  service,
  row,
  openTab,
  onStart,
  confirm,
}: {
  service: McpServiceShown;
  row: McpRow | undefined;
  openTab: OpenTab;
  onStart?: () => () => void;
  confirm: Confirm;
}) => {
  const field = useId();
  const rule = useId();
  const add = useAtomSet(addMcpAccount, { mode: "promise" });
  const signIn = useAtomSet(signInMcpAccount, { mode: "promise" });
  const signOut = useAtomSet(signOutMcpAccount, { mode: "promise" });
  const remove = useAtomSet(removeMcpAccount, { mode: "promise" });
  const [typed, setTyped] = useState("");
  const [bad, setBad] = useState(false);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);
  const waiting =
    row === undefined
      ? "Can't check these accounts right now."
      : waitingFor(row);
  const canSignIn =
    service.notYet === undefined &&
    row !== undefined &&
    row.mcp_client === "ready" &&
    row.guard === "ready";
  /** Runs one click, busy meanwhile, what it did or why not said under the form. */
  const run = async (step: () => Promise<string>) => {
    setBusy(true);
    setSaid(null);
    try {
      setSaid({ failed: false, text: await step() });
    } catch (error) {
      // Only the page's own sentences: every refusal reaches here as one (state.ts).
      setSaid({
        failed: true,
        text: error instanceof SaidHere ? error.message : GENERIC,
      });
    }
    setBusy(false);
  };
  const submit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const label = labelOf(service.id, typed);
    setBad(label === null);
    if (label === null || !canSignIn || busy) {
      return;
    }
    const started = onStart?.();
    const tab = openTab();
    void run(async () => {
      await openInTab(
        tab,
        async () => await add({ label, service: service.id })
      );
      started?.();
      setTyped("");
      return `Added ${label}. Finish signing in to ${service.name} in the new tab.`;
    });
  };
  const signInAgain = (label: string) => {
    const started = onStart?.();
    const tab = openTab();
    void run(async () => {
      await openInTab(
        tab,
        async () => await signIn({ label, service: service.id })
      );
      started?.();
      return `Sign in to ${label} in the new tab.`;
    });
  };
  const signOutOf = (label: string) => {
    void run(async () => {
      await signOut({ label, service: service.id });
      return `Signed out of ${label}.`;
    });
  };
  const removeAfterAsking = async (label: string) => {
    const sure = await confirm({
      confirmLabel: "Remove",
      description: `This signs ${label} out and takes it out of mcp-client.`,
      title: `Remove ${label}?`,
      tone: "danger",
    });
    if (sure) {
      await run(async () => {
        await remove({ label, service: service.id });
        return `Removed ${label}.`;
      });
    }
  };
  const accounts = row?.accounts ?? [];
  return (
    <>
      <ConnectionRow
        logo={
          <span className="flex size-10 shrink-0 items-center justify-center rounded-lg border">
            <ServiceLogo
              decorative
              service={service.logo ?? service.id}
              size={24}
            />
          </span>
        }
        name={<h3 className="inline text-sm font-medium">{service.name}</h3>}
        status={
          accounts.some((account) => account.state === "connected")
            ? "connected"
            : "disconnected"
        }
        description={
          service.notYet ??
          waiting ??
          `Sign in to each account on ${service.name}.`
        }
      />
      <div className="flex flex-col gap-3 pb-4 @md:pl-13">
        {accounts.length > 0 && (
          <ul className="flex flex-col divide-y rounded-lg border">
            {accounts.map((account) => (
              <AccountItem
                busy={busy || row?.mcp_client !== "ready"}
                canSignIn={canSignIn}
                key={account.server}
                onRemove={() => {
                  void removeAfterAsking(account.label);
                }}
                onSignIn={() => {
                  signInAgain(account.label);
                }}
                onSignOut={() => {
                  signOutOf(account.label);
                }}
                row={account}
              >
                {service.id === "cloudflare" && (
                  <AgentAccess
                    row={account}
                    busy={busy}
                    canGrant={
                      canSignIn &&
                      account.by === "connect" &&
                      account.state === "connected" &&
                      !account.removal_incomplete
                    }
                    confirm={confirm}
                    run={run}
                  />
                )}
              </AccountItem>
            ))}
          </ul>
        )}
        {service.notYet === undefined && (
          <form
            className="flex flex-wrap items-end gap-2"
            noValidate
            onSubmit={submit}
          >
            <Field className="min-w-0 flex-1 basis-48" data-invalid={bad}>
              <FieldLabel htmlFor={field}>Account name</FieldLabel>
              <Input
                aria-describedby={rule}
                aria-invalid={bad}
                autoComplete="off"
                disabled={!canSignIn || busy}
                id={field}
                onChange={(event) => {
                  setTyped(event.currentTarget.value);
                  setBad(false);
                }}
                value={typed}
              />
              {bad ? (
                <FieldError id={rule}>
                  {LABEL_RULE} Use at most {23 - service.id.length} characters.
                </FieldError>
              ) : (
                <FieldDescription id={rule}>{LABEL_RULE}</FieldDescription>
              )}
            </Field>
            <Button disabled={!canSignIn || busy} type="submit">
              Add account
            </Button>
          </form>
        )}
        {said !== null &&
          (said.failed ? (
            <p className="text-destructive text-sm" role="alert">
              {said.text}
            </p>
          ) : (
            <output className={QUIET}>{said.text}</output>
          ))}
      </div>
    </>
  );
};
