// The account menu opens the console's dialogs through its parent.
import { Button } from "console-blocks/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "console-blocks/ui/dropdown-menu";
import { Ellipsis, ExternalLink } from "lucide-react";
import { useContext } from "react";

import type { Start } from "./actions.ts";
import { ReadinessContext, goesHere, opensTab } from "./here.ts";
import { accountAt } from "./look.ts";
import type { Action, AccountRow, SuiteRow } from "./suites.ts";

export const AccountOptions = ({
  row,
  suite,
  makeDefault,
  ask,
  reconnect,
}: {
  row: AccountRow;
  suite: SuiteRow;
  makeDefault: (suite: SuiteRow, row: AccountRow) => void;
  ask: (which: "labels" | "remove") => void;
  reconnect?: { readonly action: Action; readonly onStart: Start } | undefined;
}) => {
  const readiness = useContext(ReadinessContext);
  const named = accountAt(suite, row);
  return (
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
              makeDefault(suite, row);
            }}
          >
            {suite.declared?.oneCopy === true ||
            suite.followsDefault !== undefined
              ? "Make active"
              : "Make default"}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onClick={() => {
            ask("labels");
          }}
        >
          Labels…
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => {
            ask("remove");
          }}
          variant="destructive"
        >
          Remove…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
