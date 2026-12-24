// What a feed said, as it is kept: every address left out of a private feed's rows, its ids and
// recordings as digests, and what is new told from what is known under another id.
import { randomUUID } from "node:crypto";

import { siteOf } from "./addresses.ts";
import type { Known, WrittenEpisode } from "./episode-store.ts";
import { digestOf } from "./marks.ts";
import type { Mark } from "./marks.ts";
import { withoutQuery } from "./read-feed.ts";
import type { Linked, Medium, ReadEpisode, ReadFeed } from "./read-feed.ts";

const ADDRESS = /\b(?:https?|feed|pcast|itpc|podcast):\/\/[^\s<>"')\]]+/giu;
/** One written without its scheme, as people do: www.example.com/feed?token=1. */
const BARE =
  /\b(?:[a-z0-9-]{1,63}\.){1,6}[a-z]{2,24}(?::\d{1,5})?[/?][^\s<>"')\]]*/giu;

const siteIn = (address: string) =>
  URL.canParse(address) ? siteOf(address) : "a link";

/**
 * Text of a private feed without the addresses in it, which often carry the listener's key: each
 * becomes the site it leads to, and `keys`, the parts of the feed's own address, are taken out
 * wherever else they stand.
 */
export const withoutAddresses = (text: string, keys: readonly string[]) => {
  let clean = text
    .replaceAll(ADDRESS, (address) => siteIn(address))
    .replaceAll(BARE, (address) => siteIn(`https://${address}`));
  for (const key of keys) {
    clean = clean.replaceAll(key, "…");
  }
  return clean;
};

/** How what a feed says is written: whole for a public one, without its addresses for a private. */
export interface Writing {
  readonly feedId: string;
  readonly isPrivate: boolean;
  readonly keys: readonly string[];
  readonly mark: Mark;
}

export const say = (
  writing: Pick<Writing, "isPrivate" | "keys">,
  text: string
) => (writing.isPrivate ? withoutAddresses(text, writing.keys) : text);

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
    summary: say(writing, episode.summary),
    title: say(writing, episode.title),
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
  author: feed.author === undefined ? null : say(writing, feed.author),
  description: say(writing, feed.description),
  image: openly(writing, feed.image),
  language: feed.language ?? null,
  medium: feed.medium,
  podcast_guid: showId(writing, feed),
  title: say(writing, feed.title),
  website: openly(writing, feed.website),
});

export interface Changes {
  readonly added: readonly WrittenEpisode[];
  readonly changed: readonly WrittenEpisode[];
  readonly gone: readonly string[];
}

/** An episode in the feed now, with the marks it had if its feed was public before. */
export interface Listed {
  readonly formerly: { readonly guid: string; readonly recording: string };
  readonly row: WrittenEpisode;
}

export const listedNow = (
  writing: Writing,
  episode: ReadEpisode,
  when: Parameters<typeof episodeRow>[2]
): Listed => ({
  formerly: {
    guid: digestOf(episode.guid),
    recording: digestOf(withoutQuery(episode.media[0].url)),
  },
  row: episodeRow(writing, episode, when),
});

type Traits = Pick<Known, "published_ms" | "recording" | "title">;

/** The values that stand more than once in a list. */
const repeated = (values: readonly string[]) => {
  const seen = new Set<string>();
  return new Set(
    values.filter((value) => {
      const again = seen.has(value);
      seen.add(value);
      return again;
    })
  );
};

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

/**
 * What a feed just read changes in what is kept of it. A host that gives its episodes new ids (a
 * move to another host often does) is seen through: an unknown id is the episode whose own id left
 * the feed and that has its traits. It keeps its id here.
 *
 * When several episodes are listed and none of them is known, everything in the feed was replaced
 * and its archive is not news: only what is dated after all that is known is fresh. One alone is
 * the next episode of a feed that lists only its latest.
 */
export const compared = (
  now: readonly Listed[],
  known: readonly Known[]
): Changes => {
  const byGuid = new Map(known.map((each) => [each.guid, each]));
  const listed = new Set(
    now.flatMap(({ formerly, row }) => [row.guid, formerly.guid])
  );
  const left = known.filter(({ guid }) => !listed.has(guid));
  const shared = new Set([
    ...repeated(known.map(({ recording }) => recording)),
    ...repeated(now.map(({ row }) => row.recording)),
    ...repeated(now.map(({ formerly }) => formerly.recording)),
  ]);
  const byTrait = new Map(
    left.flatMap((each) =>
      traitsOf(each, shared).map((trait) => [trait, each] as const)
    )
  );
  const taken = new Set<string>();
  const added: WrittenEpisode[] = [];
  const changed: WrittenEpisode[] = [];
  for (const { formerly, row } of now) {
    const renamed = [
      ...traitsOf(row, shared),
      ...traitsOf({ ...row, recording: formerly.recording }, shared),
    ]
      .map((trait) => byTrait.get(trait))
      .find((each) => each !== undefined && !taken.has(each.id));
    const same = byGuid.get(row.guid) ?? byGuid.get(formerly.guid) ?? renamed;
    if (same === undefined) {
      added.push(row);
      continue;
    }
    taken.add(same.id);
    if (
      same.guid !== row.guid ||
      same.digest !== row.digest ||
      same.recording !== row.recording ||
      same.listed === 0
    ) {
      changed.push({ ...row, id: same.id });
    }
  }
  let newest = 0;
  for (const { published_ms: at } of known) {
    newest = Math.max(newest, at ?? 0);
  }
  const replaced = known.length > 0 && taken.size === 0 && added.length > 1;
  const news = added.map((row) =>
    replaced && (row.published_ms ?? 0) <= newest
      ? { ...row, fresh: 0 as const }
      : row
  );
  return {
    // Oldest first, so what is reported comes in the order it came out.
    added: news.toReversed(),
    changed,
    gone: left.flatMap(({ id, listed: was }) =>
      was === 1 && !taken.has(id) ? [id] : []
    ),
  };
};
