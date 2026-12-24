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
  apart: Schema.Finite,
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

/** The feed read from one of these addresses, by their marks; a followed one before another. */
export const feedAt = (alikes: readonly string[], not = "") =>
  Effect.gen(function* feedThere() {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* read(
      FeedRow,
      sql`SELECT * FROM podcasts_feeds WHERE id <> ${not} AND ${sql.in("alike", alikes)}
          ORDER BY followed DESC LIMIT 1`
    );
    return found;
  });

/** What a feed says it is: its show's id, and the address it gives as its own. */
export interface Claim {
  readonly alikes: readonly string[];
  /** Marks of its newest episodes, by which the claim is checked. */
  readonly episodes: readonly string[];
  readonly isPrivate: boolean;
  readonly showId: string | null;
}

/**
 * The followed feed that is, by all it says, the show another claims to be: the same id or address,
 * and an episode in common. All of that can be copied, so it only ever asks the person, and nothing
 * is taken over on it. A paid edition often gives the public show's id, and the two are kept apart.
 */
export const feedClaimed = (
  { alikes, episodes, isPrivate, showId }: Claim,
  not = ""
) =>
  Effect.gen(function* sameShow() {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* read(
      FeedRow,
      sql`SELECT f.* FROM podcasts_feeds f
          WHERE f.id <> ${not} AND f.followed = 1 AND f.private = ${isPrivate ? 1 : 0}
            AND (f.podcast_guid = ${showId ?? ""} OR ${sql.in("f.alike", alikes)})
            AND EXISTS (SELECT 1 FROM podcasts_episodes e
              WHERE e.feed_id = f.id AND ${sql.in("e.guid", episodes)})
          LIMIT 1`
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
