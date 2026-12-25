// One podcast in the list: its picture, what it is, and what is wrong with it if anything. The whole
// row opens the podcast, where its episodes are and what can be done with it.
import { Badge } from "console-blocks/ui/badge";
import { Button } from "console-blocks/ui/button";
import { useAtom, useAtomSet } from "iii-effect-ui/react";

import type { Feed } from "../../src/own.contracts.ts";
import { ChangeNote, Picture } from "./bits.tsx";
import { changeFeed, opened } from "./state.ts";
import { feedWords, problemWords } from "./words.ts";

export const FeedRow = ({
  current,
  feed,
  now,
}: {
  /** Whether the list was read on this visit: only then is anything changed on its word. */
  readonly current: boolean;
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
          {/* Its press area is the whole row. */}
          <Button
            className="text-foreground h-auto max-w-full min-w-0 shrink justify-start p-0 text-left break-words whitespace-normal after:absolute after:inset-0"
            onClick={() => {
              open(feed.id);
            }}
            type="button"
            variant="link"
          >
            {feed.title}
          </Button>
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
      {feed.followed ? null : (
        // Above the button that covers the row.
        <Button
          aria-label={`Follow ${feed.title} again`}
          className="relative z-10 shrink-0"
          disabled={changed.waiting || !current}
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
    </li>
  );
};
