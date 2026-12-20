// An account of a row whose own worker signs it in, as the person names it: the name they give it
// before its first step, which becomes connect's name for it for good, and the name Rename gives
// later, which only the page shows. Its line is titled as a suite's accounts are (accountTitle in
// look.ts): the name the person gave it, with who it is under it.

import { FormSheet } from "console-blocks/blocks/forms";
import { ConnectionStatusLabel } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import { Field, FieldError, FieldLabel } from "console-blocks/ui/field";
import { Input } from "console-blocks/ui/input";
import { Pencil } from "lucide-react";
import { useId, useState } from "react";

import { readable } from "./account-name.ts";
import { QUIET } from "./look.ts";
import { OneLine } from "./one-line.tsx";
import {
  accountCalled,
  accountLook,
  runs,
  startable,
  stepAccountTitle,
  tidyTitle,
  whyNotStepName,
  whyNotStepTitle,
} from "./steps.ts";
import type { StepAccountRow, StepActions, StepRow } from "./steps.ts";
import { tidyName } from "./suites.ts";

/**
 * Connect <network>, or Add another <network> account: the person names the account first, and its
 * sign-in starts under that name. The first account's name starts as main.
 */
export const NameStepAccount = ({
  row,
  first,
  onStart,
}: {
  row: StepRow;
  first: boolean;
  onStart: (account: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const field = useId();
  const title = first
    ? `Connect ${row.name}`
    : `Add another ${row.name} account`;
  return (
    <>
      <Button
        onClick={() => {
          setName(first ? "main" : "");
          setProblem(null);
          setOpen(true);
        }}
        size="sm"
        variant={first ? "default" : "outline"}
      >
        {title}
      </Button>
      <FormSheet
        footer={
          <>
            <Button type="submit">Connect</Button>
            <Button
              onClick={() => {
                setOpen(false);
              }}
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
          </>
        }
        onOpenChange={setOpen}
        onSubmit={(event) => {
          event.preventDefault();
          const account = tidyName(name);
          const why = whyNotStepName(row, account);
          setProblem(why);
          if (why !== null) {
            return;
          }
          setOpen(false);
          onStart(account);
        }}
        open={open}
        title={title}
      >
        <Field data-invalid={problem === null ? undefined : true}>
          <FieldLabel htmlFor={field}>
            Name for the {first ? "" : "new "}
            {row.name} account
          </FieldLabel>
          <Input
            aria-describedby={problem === null ? undefined : `${field}-problem`}
            aria-invalid={problem === null ? undefined : true}
            autoComplete="off"
            id={field}
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
            placeholder="work"
            value={name}
          />
        </Field>
        {problem !== null && (
          <FieldError id={`${field}-problem`}>{problem}</FieldError>
        )}
      </FormSheet>
    </>
  );
};

/** Rename, beside the account's title: Name it until the person has named it. */
const RenameStepAccount = ({
  row,
  account,
  onRename,
}: {
  row: StepRow;
  account: StepAccountRow;
  onRename: (title: string) => void;
}) => {
  const [open, setOpen] = useState(false);
  const called = `${accountCalled(account, row.name)} at ${row.name}`;
  return (
    <>
      <Button
        aria-label={`Rename ${called}`}
        onClick={() => {
          setOpen(true);
        }}
        size="sm"
        variant="ghost"
      >
        <Pencil aria-hidden data-icon="inline-start" />
        {account.title === undefined ? "Name it" : "Rename"}
      </Button>
      <OneLine
        check={(typed) => whyNotStepTitle(row, account, tidyTitle(typed))}
        description="Only the name shown here changes. The sign-in stays as it is."
        initial={readable(account.title) ?? ""}
        label="New name"
        onOpenChange={setOpen}
        onSubmit={(typed) => {
          onRename(tidyTitle(typed));
        }}
        open={open}
        placeholder={readable(account.title) ?? "work"}
        submit="Rename"
        title={`Rename ${called}`}
      />
    </>
  );
};

/** One account: what it is called and who it is, its state, why it needs the person, and what can be done with it. */
export const AccountLine = ({
  row,
  account,
  busy,
  problem,
  actions,
}: {
  row: StepRow;
  account: StepAccountRow;
  busy: boolean;
  /** Why removing or renaming it did not go through; `again` offers to try removing it again. */
  problem: { readonly why: string; readonly again: boolean } | undefined;
  actions: StepActions;
}) => {
  const running = runs(row);
  const look = accountLook(account, running);
  const called = accountCalled(account, row.name);
  const { title, who } = stepAccountTitle(account, row.name);
  // A live login is never replaced: a connected account is removed, then signed in.
  const mayStart = startable(row) && account.status !== "connected";
  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
              {title}
            </span>
            <ConnectionStatusLabel label={look.label} status={look.status} />
            <RenameStepAccount
              account={account}
              onRename={(to) => {
                actions.rename(account.account, to);
              }}
              row={row}
            />
          </span>
          {who !== undefined && (
            <span className={`${QUIET} [overflow-wrap:anywhere]`}>{who}</span>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {mayStart && (
            <Button
              aria-label={`Sign ${called} in again`}
              disabled={busy}
              onClick={() => {
                actions.start(account.account);
              }}
              size="sm"
            >
              Sign in again
            </Button>
          )}
          <Button
            aria-label={`Remove ${called}`}
            onClick={() => {
              actions.forget(account.account);
            }}
            size="sm"
            variant="ghost"
          >
            Remove
          </Button>
        </div>
      </div>
      {account.reason !== undefined && (
        <p className={QUIET}>{account.reason}</p>
      )}
      {problem !== undefined && (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className={`${QUIET} min-w-0 flex-1 basis-48`}>{problem.why}</p>
          {problem.again && (
            <Button
              aria-label={`Try removing ${called} again`}
              onClick={() => {
                actions.forget(account.account, true);
              }}
              size="sm"
              variant="outline"
            >
              Try again
            </Button>
          )}
        </div>
      )}
    </li>
  );
};
