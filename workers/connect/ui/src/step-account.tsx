// An account of a row whose own worker signs it in. Connect names it itself when its sign-in
// starts; the name Rename gives it later is the page's alone. Its line is titled as a suite's accounts are (accountTitle in
// look.ts): the name the person gave it, with who it is under it.

import { ConnectionStatusLabel } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import { useAtomSet } from "iii-effect-ui/react";
import { Pencil } from "lucide-react";
import { useState } from "react";

import { CheckedLine, useNow } from "./check-again.tsx";
import { checkedWords, QUIET, reportIsOld } from "./look.ts";
import { OneLine } from "./one-line.tsx";
import { checkStepAccount } from "./steps-state.ts";
import {
  accountCalled,
  accountLook,
  runs,
  startable,
  stepAccountTitle,
  tidyTitle,
  whyNotStepTitle,
} from "./steps.ts";
import type { StepAccountRow, StepActions, StepRow } from "./steps.ts";

/** Rename, beside the account's title. */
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
        Rename
      </Button>
      <OneLine
        check={(typed) => whyNotStepTitle(row, account, tidyTitle(typed))}
        description="Only the name shown here changes. The sign-in stays as it is."
        initial={account.title ?? ""}
        label="New name"
        onOpenChange={setOpen}
        onSubmit={(typed) => {
          onRename(tidyTitle(typed));
        }}
        open={open}
        placeholder={account.title ?? "work"}
        submit="Rename"
        title={`Rename ${called}`}
      />
    </>
  );
};

/** When its worker last said how the account is, with Check now, as every account's row has it. */
const StepChecked = ({
  account,
  label,
  service,
}: {
  account: StepAccountRow;
  label: string;
  service: string;
}) => {
  const now = useNow();
  const check = useAtomSet(
    checkStepAccount({ account: account.account, service }),
    { mode: "promise" }
  );
  // The time a check got no answer at: said until the account has a newer one.
  const [missed, setMissed] = useState<string | null>(null);
  const last = account.checked_at;
  return (
    <CheckedLine
      label={label}
      onCheck={async () => {
        setMissed((await check(null)) ? null : (last ?? ""));
      }}
    >
      {checkedWords(
        last,
        now,
        missed === (last ?? "") || reportIsOld(last, now)
      )}
    </CheckedLine>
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
      {running && account.status === "connected" && (
        <StepChecked
          account={account}
          label={`Check ${called} at ${row.name} now`}
          service={row.id}
        />
      )}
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
