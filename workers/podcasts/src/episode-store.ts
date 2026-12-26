/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The episodes. A private feed's are kept without any address the feed gave (episode-row.ts).
import { Array as Arr, Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { NoSuchEpisode } from "./episode-errors.ts";
import { read, run, Text, Whole } from "./tables.ts";

const EpisodeRow = Schema.Struct({
  chapters: Text,
  duration_seconds: Whole,
  feed_id: Schema.String,
  finished: Schema.Finite,
  host: Schema.String,
  id: Schema.String,
  image: Text,
  listed: Schema.Finite,
  media: Schema.String,
  number: Whole,
  position_seconds: Whole,
  private: Schema.Finite,
  progress_ms: Whole,
  published_ms: Whole,
  season: Whole,
  seq: Schema.Finite,
  show: Schema.String,
  sort_ms: Schema.Finite,
  summary: Schema.String,
  title: Schema.String,
  transcripts: Schema.String,
  type: Text,
  website: Text,
});
export type EpisodeRow = typeof EpisodeRow.Type;

/** What is compared with a feed just read, to tell new from known. */
const Known = Schema.Struct({
  digest: Schema.String,
  guid: Schema.String,
  id: Schema.String,
  listed: Schema.Finite,
  published_ms: Whole,
  recording: Schema.String,
  sort_ms: Schema.Finite,
  title: Schema.String,
});
export type Known = typeof Known.Type;

/** An episode as it is written: what the feed said, and what this worker makes of it. */
// oxlint-disable-next-line typescript/consistent-type-definitions -- a type has the index signature sql.insert asks for
export type WrittenEpisode = {
  readonly id: string;
  readonly feed_id: string;
  readonly guid: string;
  readonly recording: string;
  readonly title: string;
  readonly summary: string;
  readonly published_ms: number | null;
  readonly sort_ms: number;
  readonly duration_seconds: number | null;
  readonly season: number | null;
  readonly number: number | null;
  readonly type: string | null;
  readonly image: string | null;
  readonly website: string | null;
  readonly media: string;
  readonly chapters: string | null;
  readonly transcripts: string;
  readonly digest: string;
  readonly listed: 0 | 1;
  readonly fresh: 0 | 1;
};

export const knownEpisodes = (feedId: string) =>
  Effect.gen(function* known() {
    const sql = yield* SqlClient.SqlClient;
    return yield* read(
      Known,
      sql`SELECT id, guid, recording, title, published_ms, sort_ms, digest, listed
          FROM podcasts_episodes WHERE feed_id = ${feedId}`
    );
  });

/** Rows in one statement: few enough that one message holds them, notes included. */
const BATCH = 40;

/** The columns a feed read again may change: never whether it was reported, or where the person is. */
const SAID = [
  "chapters",
  "digest",
  "duration_seconds",
  "guid",
  "image",
  "listed",
  "media",
  "number",
  "published_ms",
  "recording",
  "season",
  "sort_ms",
  "summary",
  "title",
  "transcripts",
  "type",
  "website",
] as const satisfies readonly (keyof WrittenEpisode)[];
const AGAIN = SAID.map((column) => `${column} = excluded.${column}`).join(", ");

/** Writes new episodes, and what a feed changed in those already kept. */
export const writeEpisodes = (episodes: readonly WrittenEpisode[]) =>
  Effect.gen(function* writingAll() {
    const sql = yield* SqlClient.SqlClient;
    for (const batch of Arr.chunksOf(episodes, BATCH)) {
      yield* run(
        sql`INSERT INTO podcasts_episodes ${sql.insert(batch)}
            ON CONFLICT (id) DO UPDATE SET ${sql.literal(AGAIN)}`
      );
    }
  });

/** Episodes the feed lists no more: kept, and said to be. */
export const unlist = (ids: readonly string[]) =>
  Effect.gen(function* unlisting() {
    const sql = yield* SqlClient.SqlClient;
    for (const batch of Arr.chunksOf(ids, 500)) {
      yield* run(
        sql`UPDATE podcasts_episodes SET listed = 0 WHERE ${sql.in("id", batch)}`
      );
    }
  });

/** Takes their feed's id off episodes it was given to before, for the one it stands for now. */
export const outname = (ids: readonly string[]) =>
  Effect.gen(function* outnaming() {
    const sql = yield* SqlClient.SqlClient;
    for (const batch of Arr.chunksOf(ids, 500)) {
      yield* run(
        sql`UPDATE podcasts_episodes SET guid = id WHERE ${sql.in("id", batch)}`
      );
    }
  });

/** Most episodes kept of one feed. */
const MOST_KEPT = 10_000;

/** Lets go of the oldest episodes a feed lists no more, past the most kept, unless begun or heard. */
export const trimEpisodes = (feedId: string) =>
  Effect.gen(function* trimming() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(
      sql`DELETE FROM podcasts_episodes WHERE feed_id = ${feedId} AND listed = 0
            AND position_seconds IS NULL AND finished = 0 AND id NOT IN (
              SELECT id FROM podcasts_episodes WHERE feed_id = ${feedId}
              ORDER BY listed DESC, sort_ms DESC, seq DESC LIMIT ${MOST_KEPT})`
    );
  });

const Said = Schema.Struct({
  guid: Schema.String,
  recording: Schema.String,
  seq: Schema.Finite,
  summary: Schema.String,
  title: Schema.String,
});

/**
 * Takes the links off every episode of a feed that is private from now on, and what `hide` takes out
 * of their words, and marks them as a private feed's. Those it still lists are written anew at its
 * next read; the rest never are.
 */
export const hideEpisodes = (
  feedId: string,
  hide: (text: string) => string,
  signed: (mark: string) => string
) =>
  Effect.gen(function* hiding() {
    const sql = yield* SqlClient.SqlClient;
    for (let after: number | undefined = 0; after !== undefined;) {
      const said: readonly (typeof Said.Type)[] = yield* read(
        Said,
        sql`SELECT seq, guid, recording, title, summary FROM podcasts_episodes
            WHERE feed_id = ${feedId} AND seq > ${after} ORDER BY seq LIMIT ${BATCH}`
      );
      const now = said.map(({ guid, recording, seq, summary, title }) => ({
        guid: signed(guid),
        recording: signed(recording),
        seq,
        summary: hide(summary),
        title: hide(title),
      }));
      // In one statement: a transaction has half a minute, and a feed ten thousand episodes.
      yield* run(
        sql`UPDATE podcasts_episodes SET
              guid = json_extract(now.value, '$.guid'),
              recording = json_extract(now.value, '$.recording'),
              summary = json_extract(now.value, '$.summary'),
              title = json_extract(now.value, '$.title')
            FROM json_each(${JSON.stringify(now)}) AS now
            WHERE podcasts_episodes.seq = json_extract(now.value, '$.seq')`
      );
      after = said.at(-1)?.seq;
    }
    yield* run(
      sql`UPDATE podcasts_episodes SET ${sql.update({
        chapters: null,
        digest: "",
        image: null,
        media: "[]",
        transcripts: "[]",
        website: null,
      })} WHERE feed_id = ${feedId}`
    );
  });

const EPISODE = `SELECT e.*, f.title AS show, f.private AS private, f.host AS host
  FROM podcasts_episodes e JOIN podcasts_feeds f ON f.id = e.feed_id`;

export const episodeById = (id: string) =>
  Effect.gen(function* oneEpisode() {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* read(
      EpisodeRow,
      sql`${sql.literal(EPISODE)} WHERE e.id = ${id}`
    );
    return found ?? (yield* new NoSuchEpisode({ id }));
  });

export const episodesByIds = (ids: readonly string[]) =>
  Effect.gen(function* someEpisodes() {
    const sql = yield* SqlClient.SqlClient;
    return yield* read(
      EpisodeRow,
      sql`${sql.literal(EPISODE)} WHERE ${sql.in("e.id", ids)}`
    );
  });

export interface EpisodeFilter {
  readonly after?:
    | { readonly seq: number; readonly sortMs: number }
    | undefined;
  readonly feedId?: string | undefined;
  readonly followedOnly?: boolean;
  /** Only those begun and not finished. */
  readonly begun?: boolean;
  readonly most: number;
  readonly search?: string | undefined;
  readonly sinceMs?: number | undefined;
}

/** Newest first, those without a date as their feed lists them; one more than asked for, so the caller knows whether there are more. */
export const listEpisodes = (filter: EpisodeFilter) =>
  Effect.gen(function* listing() {
    const sql = yield* SqlClient.SqlClient;
    const where = [sql`1 = 1`];
    if (filter.feedId !== undefined) {
      where.push(sql`e.feed_id = ${filter.feedId}`);
    }
    if (filter.followedOnly === true) {
      where.push(sql`f.followed = 1`);
    }
    if (filter.begun === true) {
      where.push(sql`e.finished = 0 AND e.position_seconds > 0`);
    }
    if (filter.sinceMs !== undefined) {
      where.push(sql`e.published_ms >= ${filter.sinceMs}`);
    }
    if (filter.search !== undefined) {
      const like = `%${filter.search.replaceAll(/[\\%_]/gu, String.raw`\$&`)}%`;
      where.push(
        sql`(e.title LIKE ${like} ESCAPE '\\' OR f.title LIKE ${like} ESCAPE '\\' OR e.summary LIKE ${like} ESCAPE '\\')`
      );
    }
    if (filter.after !== undefined) {
      const { seq, sortMs } = filter.after;
      where.push(
        sql`(e.sort_ms < ${sortMs} OR (e.sort_ms = ${sortMs} AND e.seq < ${seq}))`
      );
    }
    return yield* read(
      EpisodeRow,
      sql`${sql.literal(EPISODE)} WHERE ${sql.and(where)}
          ORDER BY e.sort_ms DESC, e.seq DESC LIMIT ${filter.most + 1}`
    );
  });

const Newest = Schema.Struct({ seq: Whole });

/**
 * The last number given to an episode, where an observer that comes now starts from. SQLite keeps it
 * when the episode itself is deleted.
 */
export const newestSeq = Effect.gen(function* newest() {
  const sql = yield* SqlClient.SqlClient;
  const [found] = yield* read(
    Newest,
    sql`SELECT seq FROM sqlite_sequence WHERE name = 'podcasts_episodes'`
  );
  return found?.seq ?? 0;
});

/** The new episodes written after `seq`, in the order they were. */
export const freshAfter = (seq: number, most: number) =>
  Effect.gen(function* fresh() {
    const sql = yield* SqlClient.SqlClient;
    return yield* read(
      EpisodeRow,
      sql`${sql.literal(EPISODE)} WHERE e.seq > ${seq} AND e.fresh = 1 ORDER BY e.seq LIMIT ${most}`
    );
  });

export const writeProgress = (
  id: string,
  fields: {
    readonly finished: 0 | 1;
    readonly position_seconds?: number;
    readonly progress_ms: number;
  }
) =>
  Effect.gen(function* progress() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(
      sql`UPDATE podcasts_episodes SET ${sql.update(fields)} WHERE id = ${id}`
    );
  });
