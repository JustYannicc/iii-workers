// The archive functions: bring another tracker's export in, say what is there, take it out again.
// Each call is one transaction, so a call that fails leaves nothing half done, and the same call
// again is safe. None of it raises watching::on-watch: what was watched years ago is no news.
import { Effect, Schema } from "effect";
import { SqlClient } from "effect/sql";
import { EvlogLogger, implement } from "iii-effect";

import { bringEntries, bringLists, bringRatings } from "./archive-lists.ts";
import { bringPlays } from "./archive-plays.ts";
import {
  Archive,
  importArchive,
  listArchives,
  listRatings,
  removeArchive,
} from "./archive.contracts.ts";
import { HistoryUnavailable } from "./errors.ts";
import { settings } from "./settings.ts";
import { Item } from "./shapes.ts";
import { unavailable } from "./store.ts";

/** One transaction, its own failures said as the history's. */
const together = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  SqlClient.SqlClient.pipe(
    Effect.flatMap((sql) => sql.withTransaction(effect)),
    Effect.mapError((failure) =>
      failure instanceof HistoryUnavailable
        ? failure
        : new HistoryUnavailable({
            reason: "its database did not finish the transaction",
          })
    )
  );

const importLive = implement(importArchive, (input) =>
  Effect.gen(function* importHandler() {
    const log = yield* EvlogLogger;
    const { archive, dry_run: dryRun = false } = input;
    const { finished_fraction, merge_minutes } = yield* settings.get;
    const window = {
      finishedFraction: finished_fraction,
      mergeMinutes: merge_minutes,
    };
    const { entries = [], lists = [], plays = [], ratings = [] } = input;
    const counts = yield* together(
      Effect.gen(function* bringing() {
        return {
          lists: yield* bringLists(archive, lists, dryRun),
          entries: yield* bringEntries(archive, entries, lists, dryRun),
          plays: yield* bringPlays(archive, plays, window, dryRun),
          ratings: yield* bringRatings(archive, ratings, dryRun),
        };
      })
    );
    log.set({ watching: { archive, dry_run: dryRun, import: counts } });
    return counts;
  })
);

const decodeArchives = Schema.decodeUnknownEffect(Schema.Array(Archive));

const listLive = implement(listArchives, () =>
  Effect.gen(function* listHandler() {
    const log = yield* EvlogLogger;
    const sql = yield* SqlClient.SqlClient;
    const archives =
      yield* sql`WITH names AS (SELECT archive FROM watching_archive_plays
          UNION SELECT archive FROM watching_ratings
          UNION SELECT archive FROM watching_own_lists WHERE archive IS NOT NULL)
        SELECT archive,
          (SELECT COUNT(*) FROM watching_archive_plays p WHERE p.archive = n.archive) AS plays,
          (SELECT COUNT(*) FROM watching_archive_plays p WHERE p.archive = n.archive AND same_as IS NOT NULL) AS hidden,
          (SELECT COUNT(*) FROM watching_ratings r WHERE r.archive = n.archive) AS ratings,
          (SELECT COUNT(*) FROM watching_own_lists l WHERE l.archive = n.archive) AS lists,
          (SELECT COUNT(*) FROM watching_own_list_items i WHERE i.archive = n.archive) AS entries
        FROM names n ORDER BY archive`.pipe(
        Effect.flatMap(decodeArchives),
        Effect.mapError(unavailable)
      );
    log.set({ watching: { archives: archives.length } });
    return { archives };
  })
);

const Counted = Schema.Struct({
  entries: Schema.Int,
  kept: Schema.Int,
  lists: Schema.Int,
  plays: Schema.Int,
  ratings: Schema.Int,
});
const decodeCounted = Schema.decodeUnknownEffect(Schema.Tuple([Counted]));

const removeLive = implement(
  removeArchive,
  ({ archive, dry_run: dryRun = false, even_changed: evenChanged = false }) =>
    Effect.gen(function* removeHandler() {
      const log = yield* EvlogLogger;
      const removed = yield* together(
        Effect.gen(function* removing() {
          const sql = yield* SqlClient.SqlClient;
          // A play the person changed stays, unless it stands behind another: that one took over
          // what they changed.
          const kept = sql`SELECT a.play_id FROM watching_archive_plays a
            JOIN watching_plays p ON p.id = a.play_id
            WHERE a.archive = ${archive} AND a.same_as IS NULL AND ${evenChanged ? 0 : 1} = 1
              AND (p.forgotten = 1 OR p.locked <> '' OR p.note IS NOT NULL)`;
          const gone = sql`SELECT play_id FROM watching_archive_plays
            WHERE archive = ${archive} AND play_id NOT IN (${kept})`;
          const [counted] = yield* sql`SELECT
              (SELECT COUNT(*) FROM (${gone})) AS plays,
              (SELECT COUNT(*) FROM (${kept})) AS kept,
              (SELECT COUNT(*) FROM watching_ratings WHERE archive = ${archive}) AS ratings,
              (SELECT COUNT(*) FROM watching_own_lists WHERE archive = ${archive}) AS lists,
              (SELECT COUNT(*) FROM watching_own_list_items WHERE archive = ${archive}) AS entries`.pipe(
            Effect.flatMap(decodeCounted)
          );
          if (dryRun) {
            return counted;
          }
          // A play of another archive that stood behind one of these stands behind what that one
          // stood behind, or shows again. Each round goes one step up a chain that ends.
          let moving = true;
          while (moving) {
            const [stuck] =
              yield* sql`SELECT play_id FROM watching_archive_plays WHERE archive <> ${archive} AND same_as IN (${gone}) LIMIT 1`;
            moving = stuck !== undefined;
            if (moving) {
              yield* sql`UPDATE watching_archive_plays SET same_as =
                  (SELECT up.same_as FROM watching_archive_plays up WHERE up.play_id = watching_archive_plays.same_as)
                WHERE archive <> ${archive} AND same_as IN (${gone})`;
            }
          }
          yield* sql`DELETE FROM watching_plays WHERE id IN (${gone})`;
          yield* sql`DELETE FROM watching_archive_plays
            WHERE archive = ${archive} AND play_id NOT IN (SELECT id FROM watching_plays)`;
          yield* sql`DELETE FROM watching_ratings WHERE archive = ${archive}`;
          yield* sql`DELETE FROM watching_own_list_items WHERE archive = ${archive}`;
          yield* sql`DELETE FROM watching_own_lists WHERE archive = ${archive}`;
          return counted;
        }).pipe(Effect.mapError(unavailable))
      );
      log.set({ watching: { archive, dry_run: dryRun, removed } });
      return removed;
    })
);

const RatingRow = Schema.Struct({
  item: Schema.Union([Item, Schema.fromJsonString(Item)]),
  rated_at: Schema.NullOr(Schema.String),
  rating: Schema.Finite,
});
const decodeRatings = Schema.decodeUnknownEffect(Schema.Array(RatingRow));

const ratingsLive = implement(listRatings, ({ limit = 50, offset = 0 }) =>
  Effect.gen(function* ratingsHandler() {
    const log = yield* EvlogLogger;
    const sql = yield* SqlClient.SqlClient;
    const found = yield* sql`SELECT item, rating, rated_at FROM watching_ratings
        ORDER BY rated_ms DESC, archive, rating_key LIMIT ${limit + 1} OFFSET ${offset}`.pipe(
      Effect.mapError(unavailable)
    );
    const page = yield* decodeRatings(found.slice(0, limit)).pipe(
      Effect.mapError(unavailable)
    );
    log.set({ watching: { ratings: page.length } });
    return {
      next_offset: found.length > limit ? offset + limit : null,
      ratings: page.map(({ item, rated_at, rating }) =>
        rated_at === null ? { item, rating } : { item, rated_at, rating }
      ),
    };
  })
);

export const archiveLive = [
  importLive,
  listLive,
  removeLive,
  ratingsLive,
] as const;
