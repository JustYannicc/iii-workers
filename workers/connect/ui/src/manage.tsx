// What a person does with an account besides signing it in again: rename it (beside its name),
// make it the default, put labels on it, remove it. Each is a function only this page may call; every action hands what
// was asked to the page, which keeps a refusal for the suite. Bringing in an account signed in
// elsewhere is import-account.tsx, through the same Manage. The account is named by who it is at
// the service; connect's name for it is what Rename changes.

import { Button } from "console-blocks/ui/button";
import { Pencil } from "lucide-react";
import { useState } from "react";

import type { checkImport } from "../../src/contracts.ts";
import { isOwnLabel } from "../../src/own-label.ts";
import { ExtraInputs } from "./account-inputs.tsx";
import { AccountOptions } from "./account-options.tsx";
import type { Give, Start } from "./actions.ts";
import { lostBySwitch } from "./declared.ts";
import { accountAt, accountTitle, removalWords, renameStart } from "./look.ts";
import { OneLine } from "./one-line.tsx";
import { useRowDialogs } from "./row-dialogs.ts";
import type { ImportGiven } from "./state.ts";
import { labelsOf, tidyName } from "./suites.ts";
import type { Action, AccountRow, SuiteRow } from "./suites.ts";

/** What an import's dry run says. */
export type ImportChecked = typeof checkImport.output.Type;

/** What the page does with an account, and with an account brought in. */
/** Each takes the account's row: connect's name for it is sent, its identity named. */
export interface Manage {
  readonly makeDefault: (suite: SuiteRow, row: AccountRow) => void;
  readonly rename: (suite: SuiteRow, row: AccountRow, to: string) => void;
  readonly label: (
    suite: SuiteRow,
    row: AccountRow,
    labels: readonly string[]
  ) => void;
  readonly leaveOut: (
    suite: SuiteRow,
    row: AccountRow,
    services: readonly string[]
  ) => void;
  readonly remove: (suite: SuiteRow, row: AccountRow) => void;
  /** The person says the open website sign-in is done; settles when connect has answered. */
  readonly finishSignIn: (suite: SuiteRow, row: AccountRow) => Promise<void>;
  /** Shows a tab of iii's browser beside the page; none on a console without panels. */
  readonly openTab?: ((tab: string) => void) | undefined;
  /** Checks a web account's unconfirmed sign-in again; settles when connect has answered. */
  readonly checkAgain: (suite: SuiteRow, row: AccountRow) => Promise<void>;
  readonly discard: (suite: SuiteRow, row: AccountRow) => Promise<void>;
  readonly checkImport: (given: ImportGiven) => Promise<ImportChecked>;
  readonly bringIn: (given: ImportGiven) => Promise<void>;
}

/** Why a new name for an account cannot be used, if it cannot. */
const whyNotRename = (suite: SuiteRow, renamed: AccountRow, to: string) => {
  const from = renamed.account;
  if (to === "") {
    return "Give it a name, such as work or personal.";
  }
  if (to === (renamed.title ?? from)) {
    return "It has that name already.";
  }
  if (isOwnLabel(to)) {
    return "Pick a name that tells it apart, such as work or personal.";
  }
  return suite.accounts.some(
    (row) =>
      row.account !== from &&
      (row.account === to || accountTitle(row).title === to)
  )
    ? `${suite.name} has an account called ${to} already.`
    : null;
};

type Asking = "active" | "extras" | "labels" | "remove" | null;

/**
 * Rename, beside the account's name: the name the person gives it, which is how they and anything
 * set to use it tell the suite's accounts apart.
 */
export const RenameAccount = ({
  row,
  suite,
  manage,
}: {
  row: AccountRow;
  suite: SuiteRow;
  manage: Manage;
}) => {
  const [open, setOpen] = useState(false);
  const named = accountAt(suite, row);
  return (
    <>
      <Button
        aria-label={`Rename ${named}`}
        onClick={() => {
          setOpen(true);
        }}
        size="sm"
        variant="ghost"
      >
        <Pencil aria-hidden data-icon="inline-start" />
        Rename
      </Button>
      <OneLine
        check={(typed) => whyNotRename(suite, row, tidyName(typed))}
        description={
          suite.takes === "web"
            ? `Only the name shown here changes. Approvals and anything set to use this account go on calling it ${row.account}.`
            : "Anything set to use this account by its name has to use the new name. The sign-in stays as it is."
        }
        initial={renameStart(row).initial}
        label="New name"
        onOpenChange={setOpen}
        onSubmit={(typed) => {
          manage.rename(suite, row, tidyName(typed));
        }}
        open={open}
        placeholder={renameStart(row).placeholder}
        submit="Rename"
        title={`Rename ${named}`}
      />
    </>
  );
};

/** The account's other actions, behind one control beside Reconnect. */
export const AccountMenu = ({
  row,
  suite,
  manage,
  give,
  problem,
  reconnect,
  startOver,
  onReplaceKey,
  onChoose,
}: {
  row: AccountRow;
  suite: SuiteRow;
  manage: Manage;
  give: Give;
  /** What connect said of the suite's last try, shown in the sheet the menu opens. */
  problem: string | null;
  /** Opens the key form of a key's account that works; left out for any other. */
  onReplaceKey?: (() => void) | undefined;
  /** Signs a working account in again; left out while the row has the button itself. */
  reconnect?: { readonly action: Action; readonly onStart: Start } | undefined;
  /** Ends an open website sign-in and opens it anew; left out while none is open. */
  startOver?: { readonly action: Action; readonly onStart: Start } | undefined;
  /** Opens the checklist of the suite's services, where there is one with something to choose. */
  onChoose?: (() => void) | undefined;
}) => {
  const { ConfirmDialog } = useRowDialogs();
  const [asking, setAsking] = useState<Asking>(null);
  const closeOr = (which: Exclude<Asking, null>) => (open: boolean) => {
    setAsking(open ? which : null);
  };
  const named = accountAt(suite, row);
  const lost = lostBySwitch(suite, row);
  return (
    <>
      <AccountOptions
        ask={setAsking}
        makeDefault={(at, account) => {
          // Asked only when the server loses something by it.
          if (lost === undefined) {
            manage.makeDefault(at, account);
          } else {
            setAsking("active");
          }
        }}
        onReplaceKey={onReplaceKey}
        onChoose={onChoose}
        reconnect={reconnect}
        startOver={startOver}
        row={row}
        suite={suite}
      />
      <OneLine
        check={() => null}
        description="Words such as personal or work, which rules use to treat accounts alike across services. These replace the ones it has."
        initial={row.labels.join(", ")}
        label="Labels, with commas between"
        onOpenChange={closeOr("labels")}
        onSubmit={(typed) => {
          manage.label(suite, row, labelsOf(typed));
        }}
        open={asking === "labels"}
        placeholder="personal, work"
        submit="Save labels"
        title={`Labels of ${named}`}
      />
      <ExtraInputs
        give={give}
        onOpenChange={closeOr("extras")}
        open={asking === "extras"}
        problem={problem}
        row={row}
        suite={suite}
      />
      <ConfirmDialog
        confirmLabel="Make active"
        description={lost ?? ""}
        onConfirm={() => {
          manage.makeDefault(suite, row);
        }}
        onOpenChange={closeOr("active")}
        open={asking === "active"}
        title={`Make ${named} active?`}
      />
      <ConfirmDialog
        confirmLabel="Remove"
        description={removalWords(suite)}
        onConfirm={() => {
          manage.remove(suite, row);
        }}
        onOpenChange={closeOr("remove")}
        open={asking === "remove"}
        title={`Remove ${named}?`}
        tone="danger"
      />
    </>
  );
};
