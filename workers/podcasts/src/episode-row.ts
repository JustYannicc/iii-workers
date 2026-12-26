// What a feed said, as it is kept: every address left out of a private feed's rows, its ids and
// recordings as digests, and what is new told from what is known under another id.
import { randomUUID } from "node:crypto";

import type { Known, WrittenEpisode } from "./episode-store.ts";
import { digestOf } from "./marks.ts";
import type { Mark } from "./marks.ts";
import { repeated, withoutQuery } from "./read-feed.ts";
import type { Linked, Medium, ReadEpisode, ReadFeed } from "./read-feed.ts";

/** How what a feed says is written: with its addresses for a public one, without for a private. */
export interface Writing {
  readonly feedId: string;
  readonly isPrivate: boolean;
  readonly mark: Mark;
  /** The marks its episodes may still be kept under, from when it was private. */
  readonly former: readonly Mark[];
}

const openly = <T>(writing: Writing, value: T | undefined) =>
  writing.isPrivate ? null : (value ?? null);

const medium = (writing: Writing, { url, ...rest }: Medium) =>
  writing.isPrivate ? rest : { ...rest, url };

const linked = (writing: Writing, { url, ...rest }: Linked) =>
  writing.isPrivate ? rest : { ...rest, url };

/** An episode as it is written. `fresh` and `listed` are the refresh's to say. */
export const episodeRow = (
  writing: Writing,
  episode: ReadEpisode,
  { fresh, nowMs }: { readonly fresh: boolean; readonly nowMs: number }
): WrittenEpisode => {
  const said = {
    chapters:
      episode.chapters === undefined
        ? null
        : JSON.stringify(linked(writing, episode.chapters)),
    duration_seconds: episode.durationSeconds ?? null,
    image: openly(writing, episode.image),
    media: JSON.stringify(episode.media.map((each) => medium(writing, each))),
    number: episode.number ?? null,
    published_ms: episode.publishedMs ?? null,
    season: episode.season ?? null,
    summary: episode.summary,
    title: episode.title,
    transcripts: JSON.stringify(
      episode.transcripts.map((each) => linked(writing, each))
    ),
    type: episode.type ?? null,
    website: openly(writing, episode.website),
  };
  return {
    ...said,
    digest: digestOf(said),
    feed_id: writing.feedId,
    fresh: fresh ? 1 : 0,
    guid: writing.mark(episode.guid),
    // Its own, never made of what the feed calls it; one already kept has its id put back.
    id: randomUUID(),
    listed: 1,
    // A host moves files and signs their addresses, so only the path says which recording it is.
    recording: writing.mark(withoutQuery(episode.media[0].url)),
    sort_ms: episode.publishedMs ?? nowMs,
  };
};

/**
 * A show's id across apps, as it is kept. It is often made of the feed's own address, so a private
 * feed's is a mark, and is not answered.
 */
export const showId = (
  writing: Pick<Writing, "isPrivate" | "mark">,
  { guid }: ReadFeed
) => {
  if (guid === undefined) {
    return null;
  }
  return writing.isPrivate ? writing.mark(guid) : guid;
};

/** The feed's own fields as they are written. */
export const feedFields = (writing: Writing, feed: ReadFeed) => ({
  author: feed.author ?? null,
  description: feed.description,
  image: openly(writing, feed.image),
  language: feed.language ?? null,
  medium: feed.medium,
  podcast_guid: showId(writing, feed),
  title: feed.title,
  website: openly(writing, feed.website),
});

export interface Changes {
  readonly added: readonly WrittenEpisode[];
  readonly changed: readonly WrittenEpisode[];
  readonly gone: readonly string[];
  /** Kept episodes whose id the feed has since given to another. */
  readonly outnamed: readonly string[];
}

type Marks = Pick<Known, "guid" | "recording">;

/** An episode in the feed now, with the marks it may have been kept under before. */
export interface Listed {
  readonly former: readonly Marks[];
  readonly row: WrittenEpisode;
}

export const listedNow = (
  writing: Writing,
  episode: ReadEpisode,
  when: Parameters<typeof episodeRow>[2]
): Listed => ({
  former: writing.former.map((mark) => ({
    guid: mark(episode.guid),
    recording: mark(withoutQuery(episode.media[0].url)),
  })),
  row: episodeRow(writing, episode, when),
});

type Traits = Pick<Known, "published_ms" | "recording" | "title">;

/**
 * What an episode is known by once its id is another: the time it came out, with its title or its
 * recording; without a time, its title and its recording. A recording many episodes share, such as
 * one script that plays them all, says nothing.
 */
const traitsOf = (
  { published_ms: at, recording, title }: Traits,
  shared: ReadonlySet<string>
) => {
  const own = !shared.has(recording);
  if (at === null) {
    return own ? [JSON.stringify(["undated", title, recording])] : [];
  }
  const byTitle = JSON.stringify([at, "title", title]);
  return own
    ? [JSON.stringify([at, "recording", recording]), byTitle]
    : [byTitle];
};

/** Whether an id stands for another episode now: nothing else of the one it was given to is left. */
const isAnother = (was: Known, { former, row }: Listed) =>
  was.title !== row.title &&
  ![row, ...former].some(({ recording }) => recording === was.recording) &&
  (row.published_ms === null || row.published_ms !== was.published_ms);

/** Most new episodes of one feed reported at one read; more is no show's pace. */
const MOST_NEWS = 500;

/** The new episodes, and which of them are news, newest first as they come. */
const newsIn = (
  added: readonly WrittenEpisode[],
  known: readonly Known[],
  replaced: boolean
) => {
  let newest = 0;
  for (const { published_ms: at } of known) {
    newest = Math.max(newest, at ?? 0);
  }
  return added.map((row, at) =>
    at >= MOST_NEWS || (replaced && (row.published_ms ?? 0) <= newest)
      ? { ...row, fresh: 0 as const }
      : row
  );
};

/**
 * Which kept episode each one listed now is, if any. A host that gives its episodes new ids (a move
 * to another host often does) is seen through: an unknown id is the episode whose own id left the
 * feed and that has its traits.
 */
export const recognised = (now: readonly Listed[], known: readonly Known[]) => {
  const byGuid = new Map(known.map((each) => [each.guid, each]));
  const named = ({ former, row }: Listed) =>
    [row, ...former].flatMap(({ guid }) => byGuid.get(guid) ?? []).at(0);
  const outnamed = new Set(
    now.flatMap((each) => {
      const was = named(each);
      return was !== undefined && isAnother(was, each) ? [was.id] : [];
    })
  );
  const listed = new Set(
    now.flatMap(({ former, row }) => [row, ...former].map(({ guid }) => guid))
  );
  const left = known.filter(
    ({ guid, id }) => !listed.has(guid) || outnamed.has(id)
  );
  const shared = new Set([
    ...repeated(known.map(({ recording }) => recording)),
    ...repeated(now.map(({ row }) => row.recording)),
  ]);
  const byTrait = new Map(
    left.flatMap((each) =>
      traitsOf(each, shared).map((trait) => [trait, each] as const)
    )
  );
  const taken = new Set<string>();
  const pairs = now.map((each) => {
    const { former, row } = each;
    const was = named(each);
    const same =
      was !== undefined && !outnamed.has(was.id)
        ? was
        : [row.recording, ...former.map(({ recording }) => recording)]
            .flatMap((recording) => traitsOf({ ...row, recording }, shared))
            .map((trait) => byTrait.get(trait))
            .find((found) => found !== undefined && !taken.has(found.id));
    if (same !== undefined) {
      taken.add(same.id);
    }
    return { row, same };
  });
  return { left, outnamed, pairs, taken };
};

/**
 * What a feed just read changes in what is kept of it. An episode recognised keeps its id here.
 *
 * When several episodes are listed and none of them is known, everything in the feed was replaced
 * and its archive is not news: only what is dated after all that is known is fresh. One alone is
 * the next episode of a feed that lists only its latest.
 */
export const compared = (
  now: readonly Listed[],
  known: readonly Known[]
): Changes => {
  const { left, outnamed, pairs, taken } = recognised(now, known);
  const added: WrittenEpisode[] = [];
  const changed: WrittenEpisode[] = [];
  for (const { row, same } of pairs) {
    if (same === undefined) {
      added.push(row);
      continue;
    }
    if (
      same.guid !== row.guid ||
      same.digest !== row.digest ||
      same.recording !== row.recording ||
      same.listed === 0
    ) {
      changed.push({
        ...row,
        id: same.id,
        // One without a date stays where it was first put.
        sort_ms: row.published_ms ?? same.sort_ms,
      });
    }
  }
  // One new episode under an old id does not make the rest of an archive news.
  const replaced = known.length > 0 && taken.size === 0 && added.length > 1;
  return {
    // Oldest first, so what is reported comes in the order it came out.
    added: newsIn(added, known, replaced).toReversed(),
    changed,
    gone: left.flatMap(({ id, listed: was }) =>
      was === 1 && !taken.has(id) ? [id] : []
    ),
    outnamed: [...outnamed],
  };
};
