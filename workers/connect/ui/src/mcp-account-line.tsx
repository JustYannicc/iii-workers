// One account of an MCP server on the page, as every other account's line is: its name with its
// status and Rename beside it, the one thing it needs now, and the rest behind one control.
import { ConnectionStatusLabel } from "console-blocks/blocks/settings";
import { Button } from "console-blocks/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "console-blocks/ui/dropdown-menu";
import { Ellipsis, ExternalLink, Pencil } from "lucide-react";
import { useState } from "react";
import type { ReactNode } from "react";

import { QUIET } from "./look.ts";
import type { Look } from "./look.ts";
import {
  accountWords,
  actsOn,
  calledAt,
  chosenTitle,
  nextFor,
  whyNotMcpTitle,
} from "./mcp-accounts.ts";
import type { McpAccountRow } from "./mcp-accounts.ts";
import { OneLine } from "./one-line.tsx";
import { tidyTitle } from "./steps.ts";

/** What an account's line asks of its card. */
export interface McpAccountActions {
  readonly rename: (row: McpAccountRow, title: string) => void;
  readonly signIn: (row: McpAccountRow) => void;
  readonly signOut: (row: McpAccountRow) => void;
  readonly remove: (row: McpAccountRow) => void;
}

/** Rename, beside the account's title. */
const RenameMcpAccount = ({
  accounts,
  busy,
  name,
  onRename,
  row,
  title,
}: {
  accounts: readonly McpAccountRow[];
  busy: boolean;
  name: string;
  onRename: (title: string) => void;
  row: McpAccountRow;
  title: string;
}) => {
  const [open, setOpen] = useState(false);
  const called = calledAt(name, title);
  const chosen = chosenTitle(row);
  return (
    <>
      <Button
        aria-label={`Rename ${called}`}
        disabled={busy}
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
        check={(typed) => whyNotMcpTitle(name, accounts, row, tidyTitle(typed))}
        description="Only the name shown here changes. The sign-in stays as it is."
        initial={chosen}
        label="New name"
        onOpenChange={setOpen}
        onSubmit={(typed) => {
          onRename(tidyTitle(typed));
        }}
        open={open}
        placeholder={chosen === "" ? "work" : chosen}
        submit="Rename"
        title={`Rename ${called}`}
      />
    </>
  );
};

export const McpAccountLine = ({
  accounts,
  actions,
  busy,
  canChange,
  canSignIn,
  children,
  look,
  name,
  row,
  title,
}: {
  /** Every account of the service, whose names Rename does not give twice. */
  accounts: readonly McpAccountRow[];
  actions: McpAccountActions;
  busy: boolean;
  /** Whether signing out and removing can go through now. */
  canChange: boolean;
  canSignIn: boolean;
  children?: ReactNode;
  look: Look;
  /** The service's name. */
  name: string;
  row: McpAccountRow;
  title: string;
}) => {
  const called = calledAt(name, title);
  const next = nextFor(row);
  const words = accountWords(row);
  const fixed = busy || !canChange;
  // Its sign-in is over for good: only Remove goes through.
  const over = row.state === "remove_and_add";
  const handleSignIn = () => {
    actions.signIn(row);
  };
  const handleRemove = () => {
    actions.remove(row);
  };
  return (
    <li className="flex flex-col gap-2 p-3">
      <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 basis-40 flex-col gap-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
              {title}
            </span>
            <ConnectionStatusLabel {...look} />
            {actsOn(row) && (
              <RenameMcpAccount
                accounts={accounts}
                busy={busy}
                name={name}
                onRename={(to) => {
                  actions.rename(row, to);
                }}
                row={row}
                title={title}
              />
            )}
          </span>
          {words !== undefined && <span className={QUIET}>{words}</span>}
        </div>
        {actsOn(row) && (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {next === "sign_in" && (
              <Button
                aria-label={`Sign in again to ${called}`}
                disabled={busy || !canSignIn}
                onClick={handleSignIn}
                size="sm"
              >
                <ExternalLink aria-hidden data-icon="inline-start" />
                Sign in again
              </Button>
            )}
            {next === "remove" && (
              <Button
                aria-label={`Remove ${called}`}
                disabled={fixed}
                onClick={handleRemove}
                size="sm"
                variant="outline"
              >
                Remove
              </Button>
            )}
            {!over && (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      aria-label={`More for ${called}`}
                      size="icon-sm"
                      variant="ghost"
                    />
                  }
                >
                  <Ellipsis aria-hidden />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {next !== "sign_in" && (
                    <DropdownMenuItem
                      disabled={busy || !canSignIn}
                      onClick={handleSignIn}
                    >
                      Sign in again
                      <ExternalLink aria-hidden className="ml-auto" />
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem
                    disabled={fixed}
                    onClick={() => {
                      actions.signOut(row);
                    }}
                  >
                    Sign out
                  </DropdownMenuItem>
                  {next !== "remove" && (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        disabled={fixed}
                        onClick={handleRemove}
                        variant="destructive"
                      >
                        Remove…
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        )}
      </div>
      {children}
    </li>
  );
};
