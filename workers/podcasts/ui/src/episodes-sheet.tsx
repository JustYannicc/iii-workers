// One podcast in a sheet: what can be done with it, and its episodes, the newest first. It lists
// them; it does not play them.
import {
  BlockStateProvider,
  BlockStateRows,
  getBlockState,
} from "console-blocks/blocks/block-state";
import { blockState } from "console-blocks/state";
import { Button } from "console-blocks/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "console-blocks/ui/sheet";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  LastUpdate,
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
} from "iii-effect-ui/react";

import type { EpisodeCard, Feed } from "../../src/own.contracts.ts";
import { ChangeNote, TryAgain } from "./bits.tsx";
import { lastOf } from "./last.ts";
import { asked, changeFeed, episodes, moreEpisodes, opened } from "./state.ts";
import { episodeWords, UNREAD } from "./words.ts";

const EpisodeRow = ({
  episode,
  now,
}: {
  readonly episode: typeof EpisodeCard.Type;
  readonly now: Date;
}) => (
  <li className="flex flex-col gap-0.5 border-b py-3 last:border-b-0">
    {episode.website === undefined ? (
      <span className="font-medium break-words">{episode.title}</span>
    ) : (
      <a
        className="font-medium break-words underline-offset-4 hover:underline"
        href={episode.website}
        rel="noopener noreferrer"
        target="_blank"
      >
        {episode.title}
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    )}
    <span className="text-muted-foreground text-sm">
      {episodeWords(episode, now)}
    </span>
  </li>
);

const Episodes = ({ id }: { readonly id: string }) => {
  const result = useAtomValue(episodes(id));
  const again = useAtomRefresh(episodes(id));
  const more = useAtomSet(moreEpisodes);
  const last = lastOf(result);
  const failed = AsyncResult.isFailure(result) && !result.waiting;
  // What was read stays shown when a later read fails.
  const { errorMessage, status } =
    last === undefined ? blockState(result, () => UNREAD) : {};
  return (
    <>
      <LastUpdate onRetry={again} result={result} />
      <BlockStateProvider
        {...(errorMessage === undefined ? {} : { errorMessage })}
        state={getBlockState(status, last?.value.episodes)}
      >
        <BlockStateRows emptyMessage="No episodes yet." rows={6} />
      </BlockStateProvider>
      {status === "error" ? (
        <TryAgain busy={result.waiting} onPress={again} />
      ) : null}
      {last === undefined ? null : (
        <ul className="flex flex-col">
          {last.value.episodes.map((episode) => (
            <EpisodeRow episode={episode} key={episode.id} now={last.at} />
          ))}
        </ul>
      )}
      {last?.value.more === true ? (
        <Button
          disabled={result.waiting}
          onClick={() => {
            if (failed) {
              again();
            } else {
              more(id);
            }
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          {failed ? "That could not be read. Try again" : "Show more"}
        </Button>
      ) : null}
    </>
  );
};

/** What the person can do with a podcast. Only on what was read on this visit. */
const Actions = ({
  current,
  feed,
  now,
}: {
  readonly current: boolean;
  readonly feed: typeof Feed.Type;
  readonly now: Date;
}) => {
  const [changed, change] = useAtom(changeFeed(feed.id));
  const ask = useAtomSet(asked);
  const shared = {
    disabled: changed.waiting || !current,
    size: "sm",
    type: "button",
    variant: "outline",
  } as const;
  return (
    <div className="flex flex-col gap-2 border-b pb-4">
      <div className="flex flex-wrap gap-2">
        {feed.followed ? (
          <>
            <Button
              {...shared}
              onClick={() => {
                change("check");
              }}
            >
              Check now
            </Button>
            <Button
              {...shared}
              onClick={() => {
                ask({ feed, what: "move" });
              }}
            >
              Change address…
            </Button>
            {feed.private ? (
              <Button
                {...shared}
                onClick={() => {
                  change("open");
                }}
              >
                It is free, not private
              </Button>
            ) : null}
            <Button
              {...shared}
              onClick={() => {
                change("unfollow");
              }}
            >
              Unfollow
            </Button>
          </>
        ) : (
          <Button
            {...shared}
            onClick={() => {
              change("follow");
            }}
          >
            Follow again
          </Button>
        )}
        <Button
          {...shared}
          onClick={() => {
            ask({ feed, what: "delete" });
          }}
          variant="destructive"
        >
          Delete…
        </Button>
      </div>
      <ChangeNote now={now} result={changed} />
    </div>
  );
};

export const EpisodesSheet = ({
  current,
  feeds,
  now,
}: {
  readonly current: boolean;
  readonly feeds: readonly (typeof Feed.Type)[];
  readonly now: Date;
}) => {
  const [id, open] = useAtom(opened);
  const feed = feeds.find((each) => each.id === id);
  if (feed === undefined) {
    return null;
  }
  return (
    <Sheet
      onOpenChange={() => {
        open(undefined);
      }}
      open
    >
      <SheetContent className="data-[side=right]:w-full data-[side=right]:sm:max-w-md">
        <SheetHeader>
          <SheetTitle className="pr-8 break-words">{feed.title}</SheetTitle>
          <SheetDescription>Newest episodes first</SheetDescription>
        </SheetHeader>
        <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-4 pb-4">
          <Actions current={current} feed={feed} now={now} />
          <Episodes id={feed.id} />
        </div>
      </SheetContent>
    </Sheet>
  );
};
