/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The feeds. A private one's row names the secret its address is kept under, never the address.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { NoSuchFeed } from "./errors.ts";
import { read, run, Text, Whole } from "./tables.ts";

const FeedRow = Schema.Struct({
  added_ms: Schema.Finite,
  address: Text,
  alike: Schema.String,
  author: Text,
  checked_ms: Whole,
  description: Schema.String,
  digest: Text,
  etag: Text,
  failures: Schema.Finite,
  followed: Schema.Finite,
  host: Schema.String,
  id: Schema.String,
  image: Text,
  language: Text,
  last_modified: Text,
  medium: Schema.String,
  next_ms: Schema.Finite,
  podcast_guid: Text,
  private: Schema.Finite,
  problem: Text,
  problem_ms: Whole,
  secret: Text,
  title: Schema.String,
  website: Text,
});
export type FeedRow = typeof FeedRow.Type;

const CountedFeed = Schema.Struct({
  ...FeedRow.fields,
  episodes: Schema.Finite,
  latest_ms: Whole,
});
export type CountedFeed = typeof CountedFeed.Type;

const COUNTED = `SELECT f.*, COUNT(e.id) AS episodes, MAX(e.published_ms) AS latest_ms
  FROM podcasts_feeds f LEFT JOIN podcasts_episodes e ON e.feed_id = f.id`;

/** Every feed, the one with the newest episode first; only those followed unless `all`. */
export const listFeeds = (all: boolean) =>
  Effect.gen(function* feeds() {
    const sql = yield* SqlClient.SqlClient;
    return yield* read(
      CountedFeed,
      sql`${sql.literal(COUNTED)} WHERE f.followed >= ${all ? 0 : 1}
          GROUP BY f.id ORDER BY latest_ms DESC, f.title`
    );
  });

export const feedById = (id: string) =>
  Effect.gen(function* oneFeed() {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* read(
      CountedFeed,
      sql`${sql.literal(COUNTED)} WHERE f.id = ${id} GROUP BY f.id`
    );
    return found ?? (yield* new NoSuchFeed({ id }));
  });

/** The feed that is this show already: the same id across apps, or one of the same addresses. */
export const feedLike = (
  isPrivate: boolean,
  guid: string | undefined,
  alike: readonly string[]
) =>
  Effect.gen(function* sameFeed() {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* read(
      FeedRow,
      // A paid edition often gives the public show's id: the two are told apart, both followed.
      sql`SELECT * FROM podcasts_feeds WHERE ${sql.in("alike", alike)}
          OR (podcast_guid = ${guid ?? ""} AND private = ${isPrivate ? 1 : 0}) LIMIT 1`
    );
    return found;
  });

/** The followed feeds whose turn has come, the longest waiting first. */
export const dueFeeds = (nowMs: number, most: number) =>
  Effect.gen(function* due() {
    const sql = yield* SqlClient.SqlClient;
    return yield* read(
      FeedRow,
      sql`SELECT * FROM podcasts_feeds WHERE followed = 1 AND next_ms <= ${nowMs}
          ORDER BY next_ms LIMIT ${most}`
    );
  });

export const insertFeed = (row: FeedRow) =>
  Effect.gen(function* inserting() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(sql`INSERT INTO podcasts_feeds ${sql.insert({ ...row })}`);
  });

export const updateFeed = (id: string, fields: Partial<FeedRow>) =>
  Effect.gen(function* updating() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(
      sql`UPDATE podcasts_feeds SET ${sql.update({ ...fields })} WHERE id = ${id}`
    );
  });

export const deleteFeed = (id: string) =>
  Effect.gen(function* deleting() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(sql`DELETE FROM podcasts_episodes WHERE feed_id = ${id}`);
    yield* run(sql`DELETE FROM podcasts_feeds WHERE id = ${id}`);
  });
