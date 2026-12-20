// What a person does with an account besides signing it in again: rename it (beside its name),
// make it the default, put labels on it, remove it. Each is a function only this page may call; every action hands what
// was asked to the page, which keeps a refusal for the suite. Bringing in an account signed in
// elsewhere is import-account.tsx, through the same Manage. The account is named by who it is at
// the service; connect's name for it is what Rename changes.
import { ConfirmDialog } from "@iii-dev/console-ui";
import { FormSheet } from "console-blocks/blocks/forms";
import { Button } from "console-blocks/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "console-blocks/ui/dropdown-menu";
import { Field, FieldError, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { Ellipsis, ExternalLink, Pencil } from "lucide-react";
import { useContext, useId, useState } from "react";

import type { checkImport } from "../../src/contracts.ts";
import type { Start } from "./actions.ts";
import { ReadinessContext, goesHere, opensTab } from "./here.ts";
import { renameStart } from "./look.ts";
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
  readonly remove: (suite: SuiteRow, row: AccountRow) => void;
  readonly checkImport: (given: ImportGiven) => Promise<ImportChecked>;
  readonly bringIn: (given: ImportGiven) => Promise<void>;
}

/** Why a new name for an account cannot be used, if it cannot. */
const whyNotRename = (suite: SuiteRow, from: string, to: string) => {
  if (to === "") {
    return "Give it a name, such as work or personal.";
  }
  if (to === from) {
    return "It has that name already.";
  }
  return suite.accounts.some((row) => row.account === to)
    ? `${suite.name} has an account called ${to} already.`
    : null;
};

/** A form in a sheet that asks for one line of text and hands it on, or says why it cannot. */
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
  // Opened again, the form starts from the account as it is now.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setTyped(initial);
      setProblem(null);
    }
  }
  return (
    <FormSheet
      description={description}
      footer={
        <>
          <Button type="submit">{submit}</Button>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
        </>
      }
      onOpenChange={onOpenChange}
      onSubmit={(event) => {
        event.preventDefault();
        const why = check(typed);
        setProblem(why);
        if (why !== null) {
          return;
        }
        onOpenChange(false);
        onSubmit(typed);
      }}
      open={open}
      title={title}
    >
      <Field data-invalid={problem === null ? undefined : true}>
        <FieldLabel htmlFor={field}>{label}</FieldLabel>
        <Input
          aria-describedby={problem === null ? undefined : `${field}-problem`}
          aria-invalid={problem === null ? undefined : true}
          autoComplete="off"
          id={field}
          onChange={(event) => {
            setTyped(event.currentTarget.value);
          }}
          placeholder={placeholder}
          value={typed}
        />
        {problem !== null && (
          <FieldError id={`${field}-problem`}>{problem}</FieldError>
        )}
      </Field>
    </FormSheet>
  );
};

type Asking = "labels" | "remove" | null;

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
  const named = `${row.who} at ${suite.name}`;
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
        {row.named ? "Rename" : "Name it"}
      </Button>
      <OneLine
        check={(typed) => whyNotRename(suite, row.account, tidyName(typed))}
        description="Anything set to use this account by its name has to use the new name. The sign-in stays as it is."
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
  reconnect,
}: {
  row: AccountRow;
  suite: SuiteRow;
  manage: Manage;
  /** Signs a working account in again; left out while the row has the button itself. */
  reconnect?: { readonly action: Action; readonly onStart: Start } | undefined;
}) => {
  const readiness = useContext(ReadinessContext);
  const [asking, setAsking] = useState<Asking>(null);
  const closeOr = (which: Exclude<Asking, null>) => (open: boolean) => {
    setAsking(open ? which : null);
  };
  const named = `${row.who} at ${suite.name}`;
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={`More for ${named}`}
              size="icon-sm"
              variant="ghost"
            />
          }
        >
          <Ellipsis aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {reconnect !== undefined && (
            <DropdownMenuItem
              onClick={() => {
                reconnect.onStart(suite, reconnect.action);
              }}
            >
              Reconnect
              {opensTab(readiness, suite, reconnect.action) && (
                <ExternalLink aria-hidden className="ml-auto" />
              )}
            </DropdownMenuItem>
          )}
          {reconnect !== undefined &&
            goesHere(readiness, suite, reconnect.action, "private") && (
              <DropdownMenuItem
                onClick={() => {
                  reconnect.onStart(suite, reconnect.action, "private");
                }}
              >
                Reconnect in a private tab
              </DropdownMenuItem>
            )}
          {!row.isDefault && (
            <DropdownMenuItem
              onClick={() => {
                manage.makeDefault(suite, row);
              }}
            >
              Make default
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            onClick={() => {
              setAsking("labels");
            }}
          >
            Labels…
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => {
              setAsking("remove");
            }}
            variant="destructive"
          >
            Remove…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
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
      <ConfirmDialog
        confirmLabel="Remove"
        description={`The account and its saved sign-in are deleted here. ${suite.name} still lists the app as allowed until you remove it there. Connecting the account again brings it back.`}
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
