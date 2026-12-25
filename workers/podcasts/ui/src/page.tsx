// The page: the podcasts iii follows, and what a person does with them. The console draws the frame
// (PageShell, its header with split and close); inside it, Dashboard Blocks from console-blocks,
// drawn inside `Blocks`. State is the atoms in state.ts, wired straight into each control.
import { PageHeader, PageMain, PageShell } from "@iii-dev/console-ui";
import type { PageRenderProps } from "@iii-dev/console-ui";
import {
  BlockStateProvider,
  BlockStateRows,
  getBlockState,
} from "console-blocks/blocks/block-state";
import { Blocks } from "console-blocks/react";
import { blockState } from "console-blocks/state";
import { Button } from "console-blocks/ui/button";
import { Card, CardContent } from "console-blocks/ui/card";
import {
  LastUpdate,
  PageScroll,
  useAtom,
  useAtomRefresh,
  useAtomSet,
  useAtomValue,
  useStanding,
} from "iii-effect-ui/react";
import { Plus, Podcast, Upload } from "lucide-react";

import type { Feed } from "../../src/own.contracts.ts";
import { AddSheet } from "./add-sheet.tsx";
import { TryAgain } from "./bits.tsx";
import { AskedDialog, ImportDialog } from "./dialogs.tsx";
import { EpisodesSheet } from "./episodes-sheet.tsx";
import { FeedRow } from "./feed-row.tsx";
import { importShown } from "./import-state.ts";
import { lastOf } from "./last.ts";
import { adding, feeds, said, stoppedShown } from "./state.ts";
import { UNREAD } from "./words.ts";

type Feeds = readonly (typeof Feed.Type)[];

const FeedList = ({
  current,
  label,
  now,
  rows,
}: {
  readonly current: boolean;
  readonly label: string;
  readonly now: Date;
  readonly rows: Feeds;
}) => (
  <ul aria-label={label} className="flex flex-col">
    {rows.map((feed) => (
      <FeedRow current={current} feed={feed} key={feed.id} now={now} />
    ))}
  </ul>
);

/** The two ways in, and what the last change did. */
const Toolbar = () => {
  const add = useAtomSet(adding);
  const importOpen = useAtomSet(importShown);
  const done = useAtomValue(said);
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {/* Always there, so a screen reader announces a change when it is made. */}
      <output className="mr-auto min-w-0 text-sm text-pretty">{done}</output>
      <div className="flex gap-2">
        <Button
          onClick={() => {
            importOpen(true);
          }}
          type="button"
          variant="outline"
        >
          <Upload aria-hidden />
          Import
        </Button>
        <Button
          onClick={() => {
            add(true);
          }}
          type="button"
        >
          <Plus aria-hidden />
          Add podcast
        </Button>
      </div>
    </div>
  );
};

/** The podcasts no longer followed, shown when the person asks for them. */
const Stopped = ({
  current,
  now,
  rows,
}: {
  readonly current: boolean;
  readonly now: Date;
  readonly rows: Feeds;
}) => {
  const [shown, setShown] = useAtom(stoppedShown);
  if (rows.length === 0) {
    return null;
  }
  return (
    <>
      <Button
        aria-expanded={shown}
        className="self-start"
        onClick={() => {
          setShown(!shown);
        }}
        size="sm"
        type="button"
        variant="ghost"
      >
        {`${shown ? "Hide" : "Show"} unfollowed (${rows.length})`}
      </Button>
      {shown ? (
        <Card className="py-0">
          <CardContent className="px-0">
            <FeedList
              current={current}
              label="Unfollowed podcasts"
              now={now}
              rows={rows}
            />
          </CardContent>
        </Card>
      ) : null}
    </>
  );
};

const Podcasts = () => {
  const result = useAtomValue(feeds);
  const again = useAtomRefresh(feeds);
  const current = useStanding(result).kind === "fresh";
  const last = lastOf(result);
  const all = last?.value.feeds ?? [];
  const followed = all.filter((feed) => feed.followed);
  // What was read stays shown when a later read fails.
  const { errorMessage, status } =
    last === undefined ? blockState(result, () => UNREAD) : {};
  const state = getBlockState(status, followed);
  return (
    <>
      <Toolbar />
      <Card className="py-0">
        <CardContent className="px-0">
          <BlockStateProvider
            {...(errorMessage === undefined ? {} : { errorMessage })}
            {...(state === undefined ? {} : { state })}
          >
            <BlockStateRows
              className="px-4 py-3"
              emptyMessage="You follow no podcasts yet. Add one, or import your list from another app."
            />
          </BlockStateProvider>
          {status === "error" ? (
            <div className="px-4 pb-4">
              <TryAgain busy={result.waiting} onPress={again} />
            </div>
          ) : null}
          {last === undefined || followed.length === 0 ? null : (
            <FeedList
              current={current}
              label="Podcasts you follow"
              now={last.at}
              rows={followed}
            />
          )}
        </CardContent>
      </Card>
      {last === undefined ? null : (
        <>
          <Stopped
            current={current}
            now={last.at}
            rows={all.filter((feed) => !feed.followed)}
          />
          <EpisodesSheet current={current} feeds={all} now={last.at} />
        </>
      )}
      <AddSheet feeds={all} />
      <ImportDialog />
      <AskedDialog current={current} />
    </>
  );
};

/** Says when the list is from an earlier visit, or could not be read again. */
const Age = () => (
  <LastUpdate onRetry={useAtomRefresh(feeds)} result={useAtomValue(feeds)} />
);

export const Page = ({ onRequestClose }: PageRenderProps) => (
  <PageShell>
    <PageHeader
      description="The podcasts iii follows for you, and their newest episodes"
      icon={<Podcast size={16} />}
      onClose={onRequestClose}
      title="Podcasts"
    />
    <PageMain>
      <PageScroll label="Podcasts">
        <Age />
        <Blocks>
          <div className="@container mx-auto flex w-full max-w-3xl flex-col gap-4 p-4">
            <Podcasts />
          </div>
        </Blocks>
      </PageScroll>
    </PageMain>
  </PageShell>
);
