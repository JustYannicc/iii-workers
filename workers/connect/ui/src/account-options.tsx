// The account menu opens the console's dialogs through its parent.
import { Button } from "console-blocks/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "console-blocks/ui/dropdown-menu";
import { useAtomRefresh } from "iii-effect-ui/react";
import { Ellipsis, ExternalLink } from "lucide-react";
import { useContext } from "react";

import type { Start } from "./actions.ts";
import { ReadinessContext, goesHere, opensTab } from "./here.ts";
import { AccountLimits } from "./limits.tsx";
import { accountAt, EXTRAS } from "./look.ts";
import { serviceLimits } from "./state.ts";
import type { Action, AccountRow, SuiteRow } from "./suites.ts";

export const AccountOptions = ({
  row,
  suite,
  makeDefault,
  ask,
  reconnect,
  startOver,
  onReplaceKey,
  onChoose,
}: {
  row: AccountRow;
  suite: SuiteRow;
  makeDefault: (suite: SuiteRow, row: AccountRow) => void;
  ask: (which: "extras" | "labels" | "remove") => void;
  onReplaceKey?: (() => void) | undefined;
  reconnect?: { readonly action: Action; readonly onStart: Start } | undefined;
  startOver?: { readonly action: Action; readonly onStart: Start } | undefined;
  onChoose?: (() => void) | undefined;
}) => {
  const readiness = useContext(ReadinessContext);
  const refreshLimits = useAtomRefresh(serviceLimits);
  const named = accountAt(suite, row);
  return (
    <DropdownMenu
      onOpenChange={(open) => {
        if (open) {
          refreshLimits();
        }
      }}
    >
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
        <DropdownMenuGroup>
          <DropdownMenuLabel className="max-w-72 whitespace-normal">
            <AccountLimits opened row={row} suite={suite} />
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        {startOver !== undefined && (
          <DropdownMenuItem
            onClick={() => {
              startOver.onStart(suite, startOver.action);
            }}
          >
            Start the sign-in over
          </DropdownMenuItem>
        )}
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
        {onReplaceKey !== undefined && (
          <DropdownMenuItem onClick={onReplaceKey}>
            {suite.keyHere?.labels === undefined
              ? "Replace key…"
              : "Replace secret…"}
          </DropdownMenuItem>
        )}
        {onChoose !== undefined && (
          <DropdownMenuItem onClick={onChoose}>
            Choose services…
          </DropdownMenuItem>
        )}
        {!row.isDefault && (
          <DropdownMenuItem
            onClick={() => {
              makeDefault(suite, row);
            }}
          >
            {suite.declared?.oneCopy === true ? "Make active" : "Make default"}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem
          onClick={() => {
            ask("labels");
          }}
        >
          Labels…
        </DropdownMenuItem>
        {row.inputs.length > 0 && (
          <DropdownMenuItem
            onClick={() => {
              ask("extras");
            }}
          >
            {EXTRAS}…
          </DropdownMenuItem>
        )}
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
