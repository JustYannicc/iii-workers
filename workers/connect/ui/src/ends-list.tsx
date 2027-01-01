// The top of the page: every account that needs its person soon, each with the one action that
// renews it. It reads nothing itself. The page passes every account, and does what a line asks for
// the way that account's row does. With nothing to do it draws nothing.
import { Button } from "console-blocks/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "console-blocks/ui/card";
import { useState } from "react";

import { endsLines } from "./ends-words.ts";
import type { EndsAccount, EndsLine } from "./ends-words.ts";
import { McpProposals } from "./mcp-proposals.tsx";
import type { Proposals } from "./mcp-proposals.tsx";
import { AccountDetails } from "./one-flow/covered.tsx";

/** The button of a line: a link where it leads to a page of the provider's. */
const LineButton = ({
  line: { account, button, url, who },
  onPress,
}: {
  readonly line: EndsLine;
  readonly onPress: () => void;
}) =>
  button === undefined ? null : (
    <Button
      aria-label={`${button}: ${who}`}
      // A page of the provider's can be opened while the lists are still the last visit's.
      disabled={account.locked === true && url === undefined}
      onClick={onPress}
      size="sm"
      variant="outline"
      {...(url === undefined
        ? {}
        : {
            nativeButton: false,
            render: (
              <a
                aria-label={`${button}: ${who}`}
                href={url}
                rel="noopener noreferrer"
                target="_blank"
              />
            ),
          })}
    >
      {button}
    </Button>
  );

/** The lines shown before the rest is only counted. */
const MOST = 5;

export const EndsList = ({
  accounts,
  onMore,
  onRenew,
  onShow,
  proposals,
}: {
  /** Every account of the page: a name is shown only where its service has several. */
  accounts: readonly EndsAccount[];
  /** Shows the rest, on the Needs attention tab. */
  onMore: () => void;
  onRenew: (account: EndsAccount) => void;
  /** Goes to the account's row. */
  onShow: (account: EndsAccount) => void;
  proposals?: Proposals | undefined;
}) => {
  const lines = endsLines(accounts);
  // Keep a focus target when the last proposal goes.
  const [returning, setReturning] = useState(false);
  const empty = lines.length === 0 && (proposals?.rows.length ?? 0) === 0;
  if (empty && !returning) {
    return null;
  }
  const more = lines.length - MOST;
  return (
    <Card
      onBlur={(event) => {
        if (event.target.tagName === "H2") {
          setReturning(false);
        }
      }}
      className={empty ? "sr-only focus-within:not-sr-only" : undefined}
    >
      <CardHeader>
        <CardTitle>
          <h2 tabIndex={-1}>Needs you</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ul className="flex flex-col gap-3">
          {lines.slice(0, MOST).map((line) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2"
              key={JSON.stringify([
                line.account.service,
                line.account.account,
                line.cures === undefined,
              ])}
            >
              <div className="flex min-w-0 flex-1 basis-48 flex-col items-start gap-0.5 text-sm">
                <p className="text-pretty wrap-anywhere">
                  <button
                    className="cursor-pointer text-left font-medium underline-offset-4 hover:underline"
                    onClick={() => {
                      onShow(line.account);
                    }}
                    type="button"
                  >
                    {line.who}
                  </button>
                  {line.text}
                </p>
                {line.covered !== undefined && (
                  <span className="text-muted-foreground flex max-w-full flex-col">
                    <AccountDetails called={line.covered} />
                  </span>
                )}
              </div>
              <LineButton
                line={line}
                onPress={() => {
                  // The sign-in comes after what is done on the page that opens.
                  (line.cures === undefined ? onRenew : onShow)(line.account);
                }}
              />
            </li>
          ))}
          {proposals !== undefined && (
            <McpProposals
              {...proposals}
              onDismiss={() => {
                setReturning(true);
              }}
            />
          )}
        </ul>
        {more > 0 && (
          <Button
            className="self-start"
            onClick={onMore}
            size="sm"
            variant="ghost"
          >
            {more} more
          </Button>
        )}
      </CardContent>
    </Card>
  );
};
