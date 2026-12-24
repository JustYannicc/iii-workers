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

import { endsLines } from "./ends-words.ts";
import type { EndsAccount } from "./ends-words.ts";

/** The lines shown before the rest is only counted. */
const MOST = 5;

export const EndsList = ({
  accounts,
  onMore,
  onRenew,
  onShow,
}: {
  /** Every account of the page: a name is shown only where its service has several. */
  accounts: readonly EndsAccount[];
  /** Shows the rest, on the Needs attention tab. */
  onMore: () => void;
  onRenew: (account: EndsAccount) => void;
  /** Goes to the account's row. */
  onShow: (account: EndsAccount) => void;
}) => {
  const lines = endsLines(accounts);
  if (lines.length === 0) {
    return null;
  }
  const more = lines.length - MOST;
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h2>Needs you</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ul className="flex flex-col gap-3">
          {lines.slice(0, MOST).map(({ account, button, text, who }) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2"
              key={JSON.stringify([account.service, account.account])}
            >
              <p className="min-w-0 flex-1 basis-48 text-sm text-pretty wrap-anywhere">
                <button
                  className="cursor-pointer text-left font-medium underline-offset-4 hover:underline"
                  onClick={() => {
                    onShow(account);
                  }}
                  type="button"
                >
                  {who}
                </button>
                {text}
              </p>
              {button !== undefined && (
                <Button
                  aria-label={`${button}: ${who}`}
                  disabled={account.locked === true}
                  onClick={() => {
                    onRenew(account);
                  }}
                  size="sm"
                  variant="outline"
                >
                  {button}
                </Button>
              )}
            </li>
          ))}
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
