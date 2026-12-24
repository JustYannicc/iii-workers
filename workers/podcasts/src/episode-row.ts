// What a feed said, as it is kept: every address left out of a private feed's rows, its ids and
// recordings as digests, and what is new told from what is known under another id.
import { createHash } from "node:crypto";

import type { Known, WrittenEpisode } from "./episode-store.ts";
import { withoutQuery } from "./read-feed.ts";
import type { Linked, Medium, ReadEpisode, ReadFeed } from "./read-feed.ts";

export const digestOf = (...parts: readonly unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

const ADDRESS = /\b(?:https?|feed|pcast):\/\/[^\s<>"')\]]+/giu;

/**
 * Text of a private feed without the addresses in it, which often carry the listener's key: each
 * becomes the site it leads to, and `keys`, the parts of the feed's own address, are taken out
 * wherever else they stand.
 */
export const withoutAddresses = (text: string, keys: readonly string[]) => {
  let clean = text.replaceAll(
    ADDRESS,
    (address) => URL.parse(address)?.hostname ?? "a link"
  );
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
}

const say = (writing: Writing, text: string) =>
  writing.isPrivate ? withoutAddresses(text, writing.keys) : text;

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
  const guid = digestOf(episode.guid);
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
    guid,
    id: digestOf(writing.feedId, guid).slice(0, 32),
    listed: 1,
    // A host moves files and signs their addresses, so only the path says which recording it is.
    recording: digestOf(withoutQuery(episode.media[0].url)),
    sort_ms: episode.publishedMs ?? nowMs,
  };
};

/** The feed's own fields as they are written. */
export const feedFields = (writing: Writing, feed: ReadFeed) => ({
  author: feed.author === undefined ? null : say(writing, feed.author),
  description: say(writing, feed.description),
  image: openly(writing, feed.image),
  language: feed.language ?? null,
  medium: feed.medium,
  podcast_guid: feed.guid ?? null,
  title: say(writing, feed.title),
  website: openly(writing, feed.website),
});

export interface Changes {
  readonly added: readonly WrittenEpisode[];
  readonly changed: readonly WrittenEpisode[];
  readonly gone: readonly string[];
}

const byTitleAndTime = (title: string, publishedMs: number | null) =>
  publishedMs === null ? undefined : digestOf(title, publishedMs);

/**
 * What a feed just read changes in what is kept of it. A host that gives its episodes new ids (a
 * move to another host often does) is seen through: an unknown id is the episode whose own id
 * left the feed and whose recording, or title and time, are the same. It keeps its id here.
 */
export const compared = (
  now: readonly WrittenEpisode[],
  known: readonly Known[]
): Changes => {
  const byGuid = new Map(known.map((each) => [each.guid, each]));
  const listed = new Set(now.map(({ guid }) => guid));
  const left = known.filter(({ guid }) => !listed.has(guid));
  const byRecording = new Map(left.map((each) => [each.recording, each]));
  const byMoment = new Map(
    left.flatMap((each) => {
      const moment = byTitleAndTime(each.title, each.published_ms);
      return moment === undefined ? [] : [[moment, each] as const];
    })
  );
  const taken = new Set<string>();
  const added: WrittenEpisode[] = [];
  const changed: WrittenEpisode[] = [];
  for (const row of now) {
    const renamed = [
      byRecording.get(row.recording),
      byMoment.get(byTitleAndTime(row.title, row.published_ms) ?? ""),
    ].find((each) => each !== undefined && !taken.has(each.id));
    const same = byGuid.get(row.guid) ?? renamed;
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
  return {
    // Oldest first, so what is reported comes in the order it came out.
    added: added.toReversed(),
    changed,
    gone: left.flatMap(({ id, listed: was }) =>
      was === 1 && !taken.has(id) ? [id] : []
    ),
  };
};
