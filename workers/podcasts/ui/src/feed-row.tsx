// One podcast in the list: its picture, what it is, what is wrong with it if anything, and its menu.
// The whole row opens its episodes.
import { DataTableRowTrigger } from "console-blocks/blocks/table";
import { Badge } from "console-blocks/ui/badge";
import { Button } from "console-blocks/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "console-blocks/ui/dropdown-menu";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { failureOf } from "iii-effect-ui";
import { useAtom, useAtomSet } from "iii-effect-ui/react";
import { Ellipsis } from "lucide-react";

import type { Feed } from "../../src/own.contracts.ts";
import { Picture, Problem } from "./bits.tsx";
import { asked, changeFeed, opened } from "./state.ts";
import { failureWords, feedWords, problemWords } from "./words.ts";

/** How long the row says what a check found; the list is read again each minute. */
const SAID_FOR_MS = 60_000;

type Changed = AsyncResult.AsyncResult<string, { readonly _tag: string }>;

/** What the last thing asked of the menu came to. */
const ChangeNote = ({
  now,
  result,
}: {
  readonly now: Date;
  readonly result: Changed;
}) => {
  if (AsyncResult.isFailure(result) && !result.waiting) {
    return <Problem words={failureWords(failureOf(result))} />;
  }
  const fresh =
    AsyncResult.isSuccess(result) &&
    now.getTime() - result.timestamp < SAID_FOR_MS;
  const words = fresh ? result.value : "";
  return (
    <output className="text-sm empty:hidden">
      {result.waiting ? "One moment…" : words}
    </output>
  );
};

const FeedMenu = ({
  busy,
  change,
  feed,
}: {
  readonly busy: boolean;
  readonly change: (what: "check" | "open" | "unfollow") => void;
  readonly feed: typeof Feed.Type;
}) => {
  const ask = useAtomSet(asked);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`More for ${feed.title}`}
            disabled={busy}
            size="icon-sm"
            type="button"
            variant="ghost"
          />
        }
      >
        <Ellipsis aria-hidden />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        {feed.followed ? (
          <>
            <DropdownMenuItem
              onClick={() => {
                change("check");
              }}
            >
              Check now
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                ask({ feed, what: "move" });
              }}
            >
              Change address…
            </DropdownMenuItem>
            {feed.private ? (
              <DropdownMenuItem
                onClick={() => {
                  change("open");
                }}
              >
                It is free, not private
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem
              onClick={() => {
                change("unfollow");
              }}
            >
              Unfollow
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuItem
          onClick={() => {
            ask({ feed, what: "delete" });
          }}
          variant="destructive"
        >
          Delete…
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

export const FeedRow = ({
  feed,
  now,
}: {
  readonly feed: typeof Feed.Type;
  /** When the list was read, which its times are told from. */
  readonly now: Date;
}) => {
  const open = useAtomSet(opened);
  const [changed, change] = useAtom(changeFeed(feed.id));
  const problem = problemWords(feed);
  return (
    <li className="hover:bg-muted/50 relative flex items-start gap-3 border-b px-4 py-3 last:border-b-0">
      <Picture image={feed.image} />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          <DataTableRowTrigger
            className="break-words"
            onClick={() => {
              open(feed.id);
            }}
            truncate={false}
          >
            {feed.title}
          </DataTableRowTrigger>
          {feed.private ? <Badge variant="secondary">Private</Badge> : null}
        </div>
        <span className="text-muted-foreground text-sm break-words">
          {feedWords(feed, now)}
        </span>
        {problem === undefined ? null : (
          <span
            className={`text-sm text-pretty ${feed.followed ? "text-destructive" : ""}`}
          >
            {problem}
          </span>
        )}
        <ChangeNote now={now} result={changed} />
      </div>
      {/* Above the button that covers the row. */}
      <div className="relative z-10 flex shrink-0 items-center gap-1">
        {feed.followed ? null : (
          <Button
            aria-label={`Follow ${feed.title} again`}
            disabled={changed.waiting}
            onClick={() => {
              change("follow");
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            Follow again
          </Button>
        )}
        <FeedMenu busy={changed.waiting} change={change} feed={feed} />
      </div>
    </li>
  );
};
