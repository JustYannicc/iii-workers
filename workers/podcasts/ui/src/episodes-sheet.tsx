// A podcast's episodes in a sheet, the newest first. It lists them; it does not play them.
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
import {
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
} from "iii-effect-ui/react";

import type { EpisodeCard, Feed } from "../../src/own.contracts.ts";
import { TryAgain } from "./bits.tsx";
import { lastOf } from "./last.ts";
import { episodes, moreEpisodes, opened } from "./state.ts";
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
  // What was read stays shown when a later read fails.
  const { errorMessage, status } =
    last === undefined ? blockState(result, () => UNREAD) : {};
  return (
    <>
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
            more(id);
          }}
          size="sm"
          type="button"
          variant="outline"
        >
          Show more
        </Button>
      ) : null}
    </>
  );
};

export const EpisodesSheet = ({
  feeds,
}: {
  readonly feeds: readonly (typeof Feed.Type)[];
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
          <Episodes id={feed.id} />
        </div>
      </SheetContent>
    </Sheet>
  );
};
