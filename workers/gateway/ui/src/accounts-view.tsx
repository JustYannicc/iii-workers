// "Accounts": every account the proxy holds, grouped by lab, with turning on and off, removing
// (behind the console's confirmation) and signing in again. Each action re-reads the list and is
// announced; after a removal, focus goes to the lab's heading (or this section's, once the lab is
// gone), never to the page's top.
import { Card, useConfirm } from "@iii-dev/console-ui";
import { errorMessage } from "@iii-dev/console-ui/format";
import { useCallback, useEffect, useRef, useState } from "react";

import { AccountRow } from "./account-row.tsx";
import type { RowActions } from "./account-row.tsx";
import type { GatewayApi } from "./api.ts";
import { LabTile } from "./bits.tsx";
import { labsOf } from "./enough.ts";
import { bringIntoView } from "./focus.ts";
import type { Announce } from "./focus.ts";
import { labName, plural } from "./format.ts";
import { isSignInProvider } from "./types.ts";
import type { Account, SignInProvider } from "./types.ts";

type Busy = "toggle" | "remove";

const without = <T,>(record: Readonly<Record<string, T>>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([entry]) => entry !== key));

/**
 * An account stays busy until the list read after its action has landed, so a button never shows
 * the old state as settled. `reading` is the list's own loading flag; an entry waits until it has
 * seen a read start (or one was already running) and then end.
 */
const useBusyUntilReread = (reading: boolean) => {
  const [busy, setBusy] = useState<Readonly<Record<string, Busy>>>({});
  // index -> a read has started since the action finished
  const settling = useRef(new Map<string, boolean>());
  const readingNow = useRef(reading);
  readingNow.current = reading;
  useEffect(() => {
    if (reading) {
      for (const index of settling.current.keys()) {
        settling.current.set(index, true);
      }
      return;
    }
    const landed = [...settling.current]
      .filter(([, seen]) => seen)
      .map(([index]) => index);
    for (const index of landed) {
      settling.current.delete(index);
    }
    if (landed.length > 0) {
      setBusy((previous) =>
        Object.fromEntries(
          Object.entries(previous).filter(([index]) => !landed.includes(index))
        )
      );
    }
  }, [reading]);
  const begin = useCallback((index: string, kind: Busy) => {
    settling.current.delete(index);
    setBusy((previous) => ({ ...previous, [index]: kind }));
  }, []);
  /** The action answered; the busy state ends with the next list read. */
  const settle = useCallback((index: string) => {
    settling.current.set(index, readingNow.current);
  }, []);
  return { begin, busy, settle };
};

const useAccountActions = (
  api: GatewayApi,
  refresh: () => void,
  reading: boolean,
  announce: Announce,
  onRemoved: (account: Account) => void
) => {
  const { begin, busy, settle } = useBusyUntilReread(reading);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const { confirm, dialog } = useConfirm();

  // A failed action shows its message beside the account; the list is re-read either way.
  const run = useCallback(
    async (
      account: Account,
      kind: Busy,
      action: () => Promise<unknown>,
      done: string
    ) => {
      const { index } = account;
      begin(index, kind);
      setErrors((previous) => without(previous, index));
      try {
        await action();
        announce(done);
        return true;
      } catch (error) {
        const message = errorMessage(error);
        setErrors((previous) => ({ ...previous, [index]: message }));
        announce(`${account.label}: ${message}`, "assertive");
        return false;
      } finally {
        settle(index);
        refresh();
      }
    },
    [announce, begin, refresh, settle]
  );

  const toggle = async (account: Account) => {
    await run(
      account,
      "toggle",
      async () => await api.setEnabled(account.index, !account.enabled),
      `${account.label} turned ${account.enabled ? "off" : "on"}.`
    );
  };

  const remove = async (account: Account) => {
    const sure = await confirm({
      confirmLabel: "Remove",
      description:
        "The proxy deletes its sign-in and stops sending it requests. Signing in to the same account again adds it back.",
      title: `Remove ${account.label}?`,
      tone: "danger",
    });
    if (!sure) {
      return;
    }
    const removed = await run(
      account,
      "remove",
      async () => await api.remove(account.index),
      `${account.label} removed.`
    );
    if (removed) {
      onRemoved(account);
    }
  };

  return { busy, dialog, errors, remove, toggle };
};

type Actions = ReturnType<typeof useAccountActions>;

const rowActions = (
  account: Account,
  actions: Actions,
  onSignIn: (provider: SignInProvider) => void
): RowActions => {
  const { kind } = account;
  const base = {
    busy: actions.busy[account.index] ?? null,
    error: actions.errors[account.index] ?? null,
    // A failed action already shows beside the account; a rejection here would be a bug.
    onRemove: () => {
      actions.remove(account).catch(reportError);
    },
    onToggle: () => {
      actions.toggle(account).catch(reportError);
    },
  };
  return isSignInProvider(kind)
    ? {
        ...base,
        onSignIn: () => {
          onSignIn(kind);
        },
      }
    : base;
};

/** After a removal: the lab's heading now, this section's heading once the lab has gone. */
const useRemovalFocus = (labs: readonly string[]) => {
  const section = useRef<HTMLHeadingElement | null>(null);
  const removedFrom = useRef<string | null>(null);
  const heading = (lab: string) =>
    section.current
      ?.closest("section")
      ?.querySelector<HTMLElement>(`[data-lab-heading="${CSS.escape(lab)}"]`) ??
    null;
  const onRemoved = (account: Account) => {
    removedFrom.current = account.kind;
    bringIntoView(heading(account.kind));
  };
  const key = labs.join(" ");
  useEffect(() => {
    const lab = removedFrom.current;
    if (lab !== null && !key.split(" ").includes(lab)) {
      removedFrom.current = null;
      bringIntoView(section.current);
    }
  }, [key]);
  return { onRemoved, section };
};

export const AccountsSection = ({
  accounts,
  api,
  now,
  when,
  refresh,
  reading,
  announce,
  onSignIn,
}: {
  accounts: readonly Account[];
  api: GatewayApi;
  now: number;
  when: (at: string) => string;
  refresh: () => void;
  /** The list is being read: an action's busy state lasts until that read lands. */
  reading: boolean;
  announce: Announce;
  onSignIn: (provider: SignInProvider) => void;
}) => {
  const labs = labsOf(accounts);
  const { onRemoved, section } = useRemovalFocus(labs);
  const actions = useAccountActions(api, refresh, reading, announce, onRemoved);
  return (
    <section
      aria-labelledby="gateway-accounts-heading"
      className="gateway-ui-section"
    >
      <div className="gateway-ui-section-head">
        <h2 id="gateway-accounts-heading" ref={section} tabIndex={-1}>
          Accounts
        </h2>
        <span className="gateway-ui-quiet">
          Every account the proxy holds, by lab
        </span>
      </div>
      {labs.map((lab) => {
        const members = accounts.filter((account) => account.kind === lab);
        const name = labName(lab);
        return (
          <div className="gateway-ui-lab-group" key={lab}>
            <div className="gateway-ui-lab">
              <LabTile lab={lab} name={name} size="small" />
              <h3
                className="gateway-ui-lab-name"
                data-lab-heading={lab}
                tabIndex={-1}
              >
                {name}
              </h3>
              <span className="gateway-ui-quiet">
                {plural(members.length, "account", "accounts")}
              </span>
            </div>
            <Card>
              <ul className="gateway-ui-account-list">
                {members.map((account) => (
                  <AccountRow
                    account={account}
                    actions={rowActions(account, actions, onSignIn)}
                    key={account.index}
                    now={now}
                    when={when}
                  />
                ))}
              </ul>
            </Card>
          </div>
        );
      })}
      {actions.dialog}
    </section>
  );
};
