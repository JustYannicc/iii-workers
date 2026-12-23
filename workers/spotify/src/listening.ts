// What the person listens to: one request each.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  listFollowedArtists,
  listRecentlyPlayed,
  listTopArtists,
  listTopTracks,
} from "./contracts.ts";
import { requireScope, service } from "./service.ts";
import { Artist, nextOffset, pageOf, Track } from "./shapes.ts";

/** Where a list goes on, as Spotify says it for the lists it does not count through. */
const Cursors = Schema.optionalKey(
  Schema.NullOr(
    Schema.Struct({
      after: Schema.optionalKey(Schema.NullOr(Schema.String)),
      before: Schema.optionalKey(Schema.NullOr(Schema.String)),
    })
  )
);

const FollowedAnswer = Schema.Struct({
  artists: Schema.Struct({ cursors: Cursors, items: Schema.Array(Artist) }),
});

export const listFollowedArtistsLive = implement(
  listFollowedArtists,
  ({ account, after, limit }) =>
    Effect.gen(function* following() {
      const log = yield* EvlogLogger;
      yield* requireScope(account, "user-follow-read");
      const { artists } = yield* service
        .send({
          account,
          method: "GET",
          path: "/v1/me/following",
          query: { after, limit, type: "artist" },
        })
        .pipe(service.as(FollowedAnswer));
      log.set({ spotify: { followed: artists.items.length } });
      return {
        artists: artists.items,
        next_after: artists.cursors?.after ?? null,
      };
    })
);

const PlayedAnswer = Schema.Struct({
  cursors: Cursors,
  next: Schema.optionalKey(Schema.NullOr(Schema.String)),
  items: Schema.Array(
    Schema.Struct({
      context: Schema.optionalKey(
        Schema.NullOr(Schema.Struct({ uri: Schema.String }))
      ),
      played_at: Schema.String,
      track: Track,
    })
  ),
});

export const listRecentlyPlayedLive = implement(
  listRecentlyPlayed,
  ({ account, after, before, limit }) =>
    Effect.gen(function* recently() {
      const log = yield* EvlogLogger;
      yield* requireScope(account, "user-read-recently-played");
      const { cursors, items, next } = yield* service
        .send({
          account,
          method: "GET",
          path: "/v1/me/player/recently-played",
          query: { after, before, limit },
        })
        .pipe(service.as(PlayedAnswer));
      log.set({ spotify: { played: items.length } });
      const more = (next ?? undefined) !== undefined && after === undefined;
      const earlier = more ? (cursors?.before ?? undefined) : undefined;
      return {
        next_before: earlier === undefined ? null : Number(earlier),
        played: items.map(({ context, played_at, track }) => ({
          context_uri: context?.uri ?? null,
          played_at,
          track,
        })),
      };
    })
);

/** Spotify's own words for how long it looks back; six months is what it takes unless told. */
const RANGES = {
  four_weeks: "short_term",
  six_months: "medium_term",
  year: "long_term",
} as const;

const TopTracks = pageOf(Track);

export const listTopTracksLive = implement(
  listTopTracks,
  ({ account, limit, offset, over = "six_months" }) =>
    requireScope(account, "user-top-read").pipe(
      Effect.andThen(
        service.send({
          account,
          method: "GET",
          path: "/v1/me/top/tracks",
          query: { limit, offset, time_range: RANGES[over] },
        })
      ),
      service.as(TopTracks),
      Effect.map((page) => ({
        next_offset: nextOffset(page),
        total: page.total,
        tracks: page.items,
      }))
    )
);

const TopArtists = pageOf(Artist);

export const listTopArtistsLive = implement(
  listTopArtists,
  ({ account, limit, offset, over = "six_months" }) =>
    requireScope(account, "user-top-read").pipe(
      Effect.andThen(
        service.send({
          account,
          method: "GET",
          path: "/v1/me/top/artists",
          query: { limit, offset, time_range: RANGES[over] },
        })
      ),
      service.as(TopArtists),
      Effect.map((page) => ({
        artists: page.items,
        next_offset: nextOffset(page),
        total: page.total,
      }))
    )
);

export const listeningLive = [
  listFollowedArtistsLive,
  listRecentlyPlayedLive,
  listTopTracksLive,
  listTopArtistsLive,
] as const;
