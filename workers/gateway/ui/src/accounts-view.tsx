import { Card, useConfirm } from "@iii-dev/console-ui";
import { errorMessage } from "@iii-dev/console-ui/format";
import { failureOf } from "iii-effect-ui";
import { confirmPrivate, useAtom } from "iii-effect-ui/react";
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

// "Accounts": every account the proxy holds, grouped by lab, with turning on and off, removing
// (behind the console's confirmation) and signing in again. Each action re-reads the list and is
// announced; after a removal, focus goes to the lab's heading (or this section's, once the lab is
// gone), never to the page's top.
import {
  accountName,
  nameInQuestion,
  nameWithoutEmail,
} from "./account-name.ts";
import { AccountRow } from "./account-row.tsx";
import type { RowActions } from "./account-row.tsx";
import { LabTile } from "./bits.tsx";
import { labsOf } from "./enough.ts";
import { bringIntoView } from "./focus.ts";
import type { Announce } from "./focus.ts";
import { labName, plural } from "./format.ts";
import { UsedByGateway } from "./resets-used-view.tsx";
import { ResetsRead, useResets } from "./resets-view.tsx";
import { accountWrite } from "./state.ts";
import { isSignInProvider } from "./types.ts";
import type { Account, SignInProvider } from "./types.ts";

const ManagedAccountRow = ({
  account,
  alike,
  announce,
  confirm,
  locked,
  now,
  onRemoved,
  onSignIn,
  when,
}: {
  account: Account;
  alike: boolean;
  announce: Announce;
  confirm: ReturnType<typeof useConfirm>["confirm"];
  locked: boolean;
  now: number;
  onRemoved: (account: Account) => void;
  onSignIn: (provider: SignInProvider) => void;
  when: (at: string) => string;
}): ReactNode => {
  const [result, write] = useAtom(accountWrite(account.index), {
    mode: "promise",
  });
  const last = useRef<RowActions["busy"]>(null);
  const failure = failureOf(result);
  const error =
    !result.waiting && failure !== undefined ? errorMessage(failure) : null;
  const run = async (kind: "toggle" | "remove") => {
    last.current = kind;
    const name = nameWithoutEmail(account);
    try {
      if (kind === "toggle") {
        await write({ kind, enabled: !account.enabled });
        announce(`${name} turned ${account.enabled ? "off" : "on"}.`);
      } else {
        await write({ kind });
        announce(`${name} removed.`);
        onRemoved(account);
      }
    } catch (error_) {
      announce(`${name}: ${errorMessage(error_)}`, "assertive");
    }
  };
  const remove = async () => {
    const sure = await confirmPrivate(confirm, (live) => ({
      confirmLabel: "Remove",
      description:
        "The proxy deletes its sign-in and stops sending it requests. Signing in to the same account again adds it back.",
      title: `Remove ${nameInQuestion(account, live)}?`,
      tone: "danger",
    }));
    if (sure) {
      await run("remove");
    }
  };
  const { kind } = account;
  const actions: RowActions = {
    busy: result.waiting ? last.current : null,
    error,
    locked,
    onRemove: () => {
      remove().catch(reportError);
    },
    onToggle: () => {
      run("toggle").catch(reportError);
    },
  };
  const row = isSignInProvider(kind)
    ? {
        ...actions,
        onSignIn: () => {
          onSignIn(kind);
        },
      }
    : actions;
  const { limits, line } = useResets({
    account,
    announce,
    confirm,
    locked,
  });
  return (
    <AccountRow
      account={account}
      actions={row}
      alike={alike}
      limits={limits}
      now={now}
      resets={line}
      when={when}
    />
  );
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
    bringIntoView(heading(account.kind) ?? section.current);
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
  now,
  when,
  announce,
  locked,
  onSignIn,
}: {
  accounts: readonly Account[];
  now: number;
  when: (at: string) => string;
  announce: Announce;
  /** The accounts are from an earlier visit. */
  locked: boolean;
  onSignIn: (provider: SignInProvider) => void;
}) => {
  const labs = labsOf(accounts);
  const { onRemoved, section } = useRemovalFocus(labs);
  const { confirm, dialog } = useConfirm();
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
        <ResetsRead />
      </div>
      <UsedByGateway announce={announce} confirm={confirm} />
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
                  <ManagedAccountRow
                    account={account}
                    alike={members.some(
                      (other) =>
                        other.index !== account.index &&
                        accountName(other) === accountName(account)
                    )}
                    announce={announce}
                    confirm={confirm}
                    locked={locked}
                    onRemoved={onRemoved}
                    onSignIn={onSignIn}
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
      {dialog}
    </section>
  );
};
