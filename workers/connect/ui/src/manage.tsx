// What a person does with an account besides signing it in again: make it the default, rename it,
// put labels on it, remove it. Each is a function only this page may call; every action hands what
// was asked to the page, which keeps a refusal for the suite. Bringing in an account signed in
// elsewhere is import-account.tsx, through the same Manage.
import {
  Button,
  ConfirmDialog,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
} from "@iii-dev/console-ui";
import { Ellipsis } from "lucide-react";
import { useId, useState } from "react";
import type { SubmitEvent } from "react";

import type { checkImport } from "../../src/contracts.ts";
import type { ImportGiven } from "./state.ts";
import { labelsOf, tidyName } from "./suites.ts";
import type { AccountRow, SuiteRow } from "./suites.ts";

/** What an import's dry run says. */
export type ImportChecked = typeof checkImport.output.Type;

/** What the page does with an account, and with an account brought in. */
export interface Manage {
  readonly makeDefault: (suite: SuiteRow, account: string) => void;
  readonly rename: (suite: SuiteRow, account: string, to: string) => void;
  readonly label: (
    suite: SuiteRow,
    account: string,
    labels: readonly string[]
  ) => void;
  readonly remove: (suite: SuiteRow, account: string) => void;
  readonly checkImport: (given: ImportGiven) => Promise<ImportChecked>;
  readonly bringIn: (given: ImportGiven) => Promise<void>;
}

/** Why a new name for an account cannot be used, if it cannot. */
const whyNotRename = (suite: SuiteRow, from: string, to: string) => {
  if (to === "") {
    return "Give it a name, such as work or personal.";
  }
  if (to === from) {
    return `It is called ${from} already.`;
  }
  return suite.accounts.some((row) => row.account === to)
    ? `${suite.name} has an account called ${to} already.`
    : null;
};

/** A dialog that asks for one line of text and hands it on, or says why it cannot. */
const OneLine = ({
  open,
  onOpenChange,
  title,
  description,
  label,
  initial,
  placeholder,
  submit,
  check,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  label: string;
  initial: string;
  placeholder: string;
  submit: string;
  check: (typed: string) => string | null;
  onSubmit: (typed: string) => void;
}) => {
  const [typed, setTyped] = useState(initial);
  const [problem, setProblem] = useState<string | null>(null);
  const field = useId();
  const change = (next: boolean) => {
    if (next) {
      setTyped(initial);
      setProblem(null);
    }
    onOpenChange(next);
  };
  const send = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    const why = check(typed);
    setProblem(why);
    if (why !== null) {
      return;
    }
    onOpenChange(false);
    onSubmit(typed);
  };
  return (
    <Dialog onOpenChange={change} open={open}>
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        <form className="connect-ui-dialog-form" onSubmit={send}>
          <label className="connect-ui-label" htmlFor={field}>
            {label}
          </label>
          <Input
            aria-describedby={problem === null ? undefined : `${field}-problem`}
            aria-invalid={problem !== null}
            autoFocus
            id={field}
            onChange={setTyped}
            placeholder={placeholder}
            value={typed}
          />
          {problem !== null && (
            <p
              className="connect-ui-error"
              id={`${field}-problem`}
              role="alert"
            >
              {problem}
            </p>
          )}
          <div className="connect-ui-dialog-actions">
            <Button
              onClick={() => {
                change(false);
              }}
              size="sm"
              variant="secondary"
            >
              Cancel
            </Button>
            <Button size="sm" type="submit" variant="primary">
              {submit}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
};

type Asking = "rename" | "labels" | "remove" | null;

/** The account's other actions, behind one control beside Reconnect. */
export const AccountMenu = ({
  row,
  suite,
  manage,
}: {
  row: AccountRow;
  suite: SuiteRow;
  manage: Manage;
}) => {
  const [asking, setAsking] = useState<Asking>(null);
  const closeOr = (which: Exclude<Asking, null>) => (open: boolean) => {
    setAsking(open ? which : null);
  };
  const named = `the ${suite.name} account ${row.account}`;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={`More for ${named}`}
            size="sm"
            variant="secondary"
          >
            <Ellipsis aria-hidden="true" size={16} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!row.isDefault && (
            <DropdownMenuItem
              onSelect={() => {
                manage.makeDefault(suite, row.account);
              }}
            >
              Make default
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onSelect={() => {
              setAsking("rename");
            }}
          >
            Rename…
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              setAsking("labels");
            }}
          >
            Labels…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onSelect={() => {
              setAsking("remove");
            }}
          >
            Remove…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <OneLine
        check={(typed) => whyNotRename(suite, row.account, tidyName(typed))}
        description="Workers that name this account have to use the new name. The sign-in stays as it is."
        initial={row.account}
        label="New name"
        onOpenChange={closeOr("rename")}
        onSubmit={(typed) => {
          manage.rename(suite, row.account, tidyName(typed));
        }}
        open={asking === "rename"}
        placeholder="work"
        submit="Rename"
        title={`Rename ${row.account}`}
      />
      <OneLine
        check={() => null}
        description="Words such as personal or work, which rules use to treat accounts alike across services. These replace the ones it has."
        initial={row.labels.join(", ")}
        label="Labels, with commas between"
        onOpenChange={closeOr("labels")}
        onSubmit={(typed) => {
          manage.label(suite, row.account, labelsOf(typed));
        }}
        open={asking === "labels"}
        placeholder="personal, work"
        submit="Save labels"
        title={`Labels of ${row.account}`}
      />
      <ConfirmDialog
        confirmLabel="Remove"
        description={`Connect forgets the account and deletes its saved sign-in. ${suite.name} still lists the app as allowed until you remove it there. Connecting the account again brings it back.`}
        onConfirm={() => {
          manage.remove(suite, row.account);
        }}
        onOpenChange={closeOr("remove")}
        open={asking === "remove"}
        title={`Remove ${named}?`}
        tone="danger"
      />
    </>
  );
};
