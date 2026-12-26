/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Which episodes have a copy in iii's storage, and until when. A copy is asked for and swept at the
// same time without either looking first: putting its end off and claiming it for deletion are one
// statement each, and only one of the two finds the line as it needs it.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { digestOf } from "./marks.ts";
import { read, run, together, Whole } from "./tables.ts";

const CopyRow = Schema.Struct({
  bucket: Schema.String,
  bytes: Schema.Finite,
  content_type: Schema.String,
  episode_id: Schema.String,
  expires_ms: Schema.Finite,
  feed_id: Schema.String,
  made_of: Schema.String,
  object_key: Schema.String,
  sha256: Schema.String,
  stored: Schema.Finite,
});
export type CopyRow = typeof CopyRow.Type;

/** What an episode is now, as far as another recording in its place would show. */
export const madeOf = (episodeId: string) =>
  Effect.gen(function* tellingNow() {
    const sql = yield* SqlClient.SqlClient;
    const [now] = yield* read(
      Schema.Struct({
        published_ms: Whole,
        recording: Schema.String,
        title: Schema.String,
      }),
      sql`SELECT title, published_ms, recording FROM podcasts_episodes WHERE id = ${episodeId}`
    );
    return digestOf(now?.title, now?.published_ms, now?.recording);
  });

/** The copy an episode has as it is now, if its file was stored and is not to go. */
export const copyOf = (episodeId: string, isNow: string) =>
  Effect.gen(function* oneCopy() {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* read(
      CopyRow,
      sql`SELECT * FROM podcasts_copies WHERE episode_id = ${episodeId} AND made_of = ${isNow} AND stored = 1 AND expires_ms > 0 ORDER BY expires_ms DESC LIMIT 1`
    );
    return found;
  });

const copyAt = (objectKey: string) =>
  Effect.gen(function* oneFile() {
    const sql = yield* SqlClient.SqlClient;
    const [found] = yield* read(
      CopyRow,
      sql`SELECT * FROM podcasts_copies WHERE object_key = ${objectKey}`
    );
    return found;
  });

/** Notes a file before it is written; false when its episode is gone by now. */
export const beginCopy = (row: CopyRow) =>
  together(
    Effect.gen(function* beginning() {
      const sql = yield* SqlClient.SqlClient;
      const there = yield* read(
        Schema.Struct({ id: Schema.String }),
        sql`SELECT id FROM podcasts_episodes WHERE id = ${row.episode_id}`
      );
      if (there.length === 0) {
        return false;
      }
      yield* run(sql`INSERT INTO podcasts_copies ${sql.insert({ ...row })}`);
      return true;
    })
  );

/** Keeps a copy until then; false when it is to go by now, as after its feed was deleted. */
export const keepUntil = (objectKey: string, expiresMs: number) =>
  Effect.gen(function* keeping() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(
      sql`UPDATE podcasts_copies SET expires_ms = ${expiresMs} WHERE object_key = ${objectKey} AND expires_ms > 0`
    );
    const row = yield* copyAt(objectKey);
    return row !== undefined && row.expires_ms > 0;
  });

/** A file is stored: it is the episode's copy from now on, and any other it had is to go. */
export const settleCopy = (row: CopyRow, expiresMs: number) =>
  together(
    Effect.gen(function* settling() {
      const sql = yield* SqlClient.SqlClient;
      const isKept = yield* keepUntil(row.object_key, expiresMs);
      if (isKept) {
        yield* run(
          sql`UPDATE podcasts_copies SET stored = 1 WHERE object_key = ${row.object_key}`
        );
        yield* run(
          sql`UPDATE podcasts_copies SET expires_ms = 0 WHERE episode_id = ${row.episode_id} AND object_key <> ${row.object_key}`
        );
      }
      return isKept;
    })
  );

/** The copies of a feed's episodes are to go, those of episodes no longer kept among them. */
export const dropCopiesOf = (feedId: string) =>
  Effect.gen(function* droppingAll() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(
      sql`UPDATE podcasts_copies SET expires_ms = 0 WHERE feed_id = ${feedId}`
    );
  });

/** Files whose time is over; those whose deletion failed come after the others. */
export const expiredCopies = (nowMs: number, most: number) =>
  Effect.gen(function* listingExpired() {
    const sql = yield* SqlClient.SqlClient;
    return yield* read(
      CopyRow,
      sql`SELECT * FROM podcasts_copies WHERE expires_ms <= ${nowMs} ORDER BY tried_ms, expires_ms LIMIT ${most}`
    );
  });

/** Takes a file for deletion, so nobody is promised it any more; false when its end was put off. */
export const claimExpired = (objectKey: string, nowMs: number) =>
  Effect.gen(function* claiming() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(
      sql`UPDATE podcasts_copies SET expires_ms = 0 WHERE object_key = ${objectKey} AND expires_ms <= ${nowMs}`
    );
    const row = yield* copyAt(objectKey);
    return row !== undefined && row.expires_ms === 0;
  });

export const forgetCopy = (objectKey: string) =>
  Effect.gen(function* forgetting() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(
      sql`DELETE FROM podcasts_copies WHERE object_key = ${objectKey}`
    );
  });

export const notDeleted = (objectKey: string, nowMs: number) =>
  Effect.gen(function* puttingBack() {
    const sql = yield* SqlClient.SqlClient;
    yield* run(
      sql`UPDATE podcasts_copies SET tried_ms = ${nowMs} WHERE object_key = ${objectKey}`
    );
  });
