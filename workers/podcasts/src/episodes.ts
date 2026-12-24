// Reading the kept episodes, and reporting the new ones as podcasts::on-episode.
import { Effect, Option, Schema } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { changes, PollFailed } from "iii-effect-adapters/changes";

import { cardOf, episodeOf, iso } from "./answers.ts";
import { getEpisode, listEpisodes, onEpisode } from "./contracts.ts";
import type { NewEpisode } from "./contracts.ts";
import * as store from "./episode-store.ts";
import type { EpisodeRow } from "./episode-store.ts";
import { settings } from "./settings.ts";

const PAGE = 50;

const decodeCursor = Schema.decodeOption(
  Schema.fromJsonString(
    Schema.Struct({ id: Schema.String, sortMs: Schema.Finite })
  )
);

/** Where a page ends, for the next to start after; one that cannot be read starts over. */
export const cursorAfter = ({ id, sort_ms }: EpisodeRow) =>
  Buffer.from(JSON.stringify({ id, sortMs: sort_ms })).toString("base64url");
export const readCursor = (cursor: string | undefined) =>
  Option.getOrUndefined(
    decodeCursor(Buffer.from(cursor ?? "", "base64url").toString("utf-8"))
  );

/** A page of episodes, and the cursor of the next when there is one. */
export const pageOf = (
  filter: Omit<store.EpisodeFilter, "after">,
  cursor: string | undefined
) =>
  Effect.gen(function* paging() {
    const found = yield* store.listEpisodes({
      ...filter,
      after: readCursor(cursor),
    });
    const rows = found.slice(0, filter.most);
    const last = rows.at(-1);
    return {
      next_cursor:
        found.length > filter.most && last !== undefined
          ? cursorAfter(last)
          : null,
      rows,
    };
  });

export const listEpisodesLive = implement(
  listEpisodes,
  ({ cursor, feed_id: feedId, limit = PAGE, search, since }) =>
    Effect.gen(function* listHandler() {
      const { next_cursor, rows } = yield* pageOf(
        {
          feedId,
          most: limit,
          search,
          sinceMs: since === undefined ? undefined : Date.parse(since),
        },
        cursor
      );
      (yield* EvlogLogger).set({ podcasts: { episodes: rows.length } });
      return { episodes: rows.map((row) => cardOf(row)), next_cursor };
    })
);

export const getEpisodeLive = implement(getEpisode, ({ id }) =>
  Effect.gen(function* getHandler() {
    (yield* EvlogLogger).set({ podcasts: { episode: id } });
    return episodeOf(yield* store.episodeById(id));
  })
);

const reported = (row: EpisodeRow): NewEpisode => {
  const episode: Types.Mutable<NewEpisode> = {
    episode_id: row.id,
    event_id: `podcasts/${row.id}`,
    feed_id: row.feed_id,
  };
  if (row.published_ms !== null) {
    episode.published_at = iso(row.published_ms);
  }
  // What a private feed says is between its maker and the person.
  if (row.private === 0) {
    episode.show = row.show;
    episode.title = row.title;
  }
  return episode;
};

/**
 * The new episodes since `cursor`, the number of the last one written: read from the database, so
 * looking asks no podcast host anything.
 */
export const newSince = (cursor: string | undefined) =>
  Effect.gen(function* looking() {
    const newest = yield* store.newestSeq;
    if (cursor === undefined) {
      return { changes: [], cursor: String(newest) };
    }
    if (Number(cursor) > newest) {
      // The database was replaced: its numbers start again.
      return {
        changes: [],
        cursor: String(newest),
        restarted: "token_dropped" as const,
      };
    }
    const rows = yield* store.freshAfter(Number(cursor), PAGE);
    return {
      changes: rows.map((row) => reported(row)),
      cursor: String(
        rows.length < PAGE ? newest : (rows.at(-1)?.seq ?? newest)
      ),
      more: rows.length === PAGE,
    };
  }).pipe(
    Effect.mapError(({ message }) => new PollFailed({ reason: message }))
  );

export const episodeEvents = changes({
  attempts: settings.get.pipe(
    Effect.map(({ event_attempts }) => event_attempts)
  ),
  dueLimit: settings.get.pipe(Effect.map(({ due_limit }) => due_limit)),
  event: onEpisode,
  every: settings.get.pipe(
    Effect.map(({ poll_seconds }) => `${poll_seconds} seconds` as const)
  ),
  poll: newSince,
});
