// The tables in the engine's database (iii's `database` worker), through Effect's SqlClient,
// and how they are read and written: feed-store.ts has the feeds, episode-store.ts
// their episodes, copy-store.ts the copies of episodes.
import { Effect, Schema } from "effect";
import { SqlClient, SqlError } from "effect/sql";

import { StoreUnavailable } from "./errors.ts";

export const migrate = Effect.gen(function* migratePodcasts() {
  const sql = yield* SqlClient.SqlClient;
  // address: a public feed's own. secret: the name a private one's is kept under. alike: a
  // mark of the address (marks.ts), by which one given twice is known. apart: the person said it is
  // followed beside another that looks like the same show. next_ms: when it is read again.
  yield* sql`CREATE TABLE IF NOT EXISTS podcasts_feeds (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    author TEXT,
    description TEXT NOT NULL,
    website TEXT,
    image TEXT,
    language TEXT,
    medium TEXT NOT NULL,
    podcast_guid TEXT,
    host TEXT NOT NULL,
    address TEXT,
    secret TEXT,
    alike TEXT NOT NULL,
    apart INTEGER NOT NULL DEFAULT 0,
    private INTEGER NOT NULL,
    followed INTEGER NOT NULL,
    added_ms INTEGER NOT NULL,
    checked_ms INTEGER,
    next_ms INTEGER NOT NULL,
    failures INTEGER NOT NULL DEFAULT 0,
    problem TEXT,
    problem_ms INTEGER,
    etag TEXT,
    last_modified TEXT,
    digest TEXT
  )`;
  // seq only grows and is never used twice: podcasts::on-episode reads on from it. fresh: new
  // since the feed was followed, so reported. guid and recording: marks (marks.ts).
  yield* sql`CREATE TABLE IF NOT EXISTS podcasts_episodes (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT NOT NULL UNIQUE,
    feed_id TEXT NOT NULL,
    guid TEXT NOT NULL,
    recording TEXT NOT NULL,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    published_ms INTEGER,
    sort_ms INTEGER NOT NULL,
    duration_seconds INTEGER,
    season INTEGER,
    number INTEGER,
    type TEXT,
    image TEXT,
    website TEXT,
    media TEXT NOT NULL,
    chapters TEXT,
    transcripts TEXT NOT NULL,
    digest TEXT NOT NULL,
    listed INTEGER NOT NULL,
    fresh INTEGER NOT NULL,
    position_seconds INTEGER,
    finished INTEGER NOT NULL DEFAULT 0,
    progress_ms INTEGER
  )`;
  // Files of episodes in iii's storage, each under a key of its own. A line is written before its
  // file, so that one cut off on the way is known and deleted too. expires_ms: when it goes, 0 once
  // it is to go whatever is asked. tried_ms: when deleting it last failed. made_of: what the episode
  // was then (copy-store.ts), since a feed can put another recording in its place.
  yield* sql`CREATE TABLE IF NOT EXISTS podcasts_copies (
    object_key TEXT PRIMARY KEY,
    bucket TEXT NOT NULL,
    episode_id TEXT NOT NULL,
    feed_id TEXT NOT NULL,
    made_of TEXT NOT NULL,
    content_type TEXT NOT NULL,
    bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    stored INTEGER NOT NULL,
    expires_ms INTEGER NOT NULL,
    tried_ms INTEGER NOT NULL DEFAULT 0
  )`;
  yield* sql`CREATE INDEX IF NOT EXISTS podcasts_copies_episode ON podcasts_copies (episode_id)`;
  yield* sql`CREATE UNIQUE INDEX IF NOT EXISTS podcasts_episodes_guid ON podcasts_episodes (feed_id, guid)`;
  yield* sql`CREATE INDEX IF NOT EXISTS podcasts_episodes_feed ON podcasts_episodes (feed_id, sort_ms, seq)`;
  yield* sql`CREATE INDEX IF NOT EXISTS podcasts_episodes_sort ON podcasts_episodes (sort_ms, seq)`;
});

/** A column that may hold nothing. */
export const Text = Schema.NullOr(Schema.String);
export const Whole = Schema.NullOr(Schema.Finite);

/** The database failed: only the kind is kept, since its message can hold what was written. */
const unavailable = (error: SqlError.SqlError | Schema.SchemaError) =>
  new StoreUnavailable({
    kind: error._tag === "SqlError" ? error.reason._tag : "unreadable row",
  });

export const read = <A, I>(
  row: Schema.Codec<A, I>,
  statement: Effect.Effect<readonly unknown[], SqlError.SqlError>
) =>
  statement.pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.Array(row))),
    Effect.mapError(unavailable)
  );

export const run = (statement: Effect.Effect<unknown, SqlError.SqlError>) =>
  statement.pipe(Effect.asVoid, Effect.mapError(unavailable));

/** Several writes as one: all of them, or none. */
export const together = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* transaction() {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql
      .withTransaction(effect)
      .pipe(
        Effect.mapError((error) =>
          SqlError.isSqlError(error) ? unavailable(error) : error
        )
      );
  });
