// The person's library: one request each. Spotify takes what to save, remove or look up as URIs in
// the query, and answers a change with nothing.
import { UnexpectedAnswer } from "connect/service";
import { Array as Arr, Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  checkLibrary,
  describeRemoveFromLibrary,
  followArtist,
  listSavedAlbums,
  listSavedEpisodes,
  listSavedShows,
  listSavedTracks,
  NotWhatWasApproved,
  removeFromLibrary,
  saveToLibrary,
  unfollowArtist,
} from "./contracts.ts";
import { byKind, removal } from "./saved.contracts.ts";
import type { Kind } from "./saved.contracts.ts";
import { requireScope, service } from "./service.ts";
import {
  Album,
  Episode,
  nextOffset,
  pageOf,
  Show,
  Track,
  uriOf,
} from "./shapes.ts";

/** Saves to the library or removes from it: things by their URI, artists among them. */
const changeLibrary = (
  account: string | undefined,
  method: "PUT" | "DELETE",
  uris: readonly string[]
) =>
  Effect.gen(function* changing() {
    const log = yield* EvlogLogger;
    log.set({ spotify: { library: { method, things: uris.length } } });
    yield* service.send({
      account,
      method,
      path: "/v1/me/library",
      query: { uris: uris.join(",") },
    });
  });

export const saveToLibraryLive = implement(
  saveToLibrary,
  ({ account, uris: refs }) => {
    const uris = refs.map(uriOf);
    return changeLibrary(account, "PUT", uris).pipe(Effect.as({ uris }));
  }
);

/**
 * Where Spotify reads several of a kind and how many at once. It took these away in February 2026
 * and gave them back in December.
 * https://developer.spotify.com/personal/documentation/web-api/references/changes/december-2026
 */
const SEVERAL = {
  album: { list: "albums", most: 20, path: "/v1/albums" },
  episode: { list: "episodes", most: 50, path: "/v1/episodes" },
  show: { list: "shows", most: 50, path: "/v1/shows" },
  track: { list: "tracks", most: 100, path: "/v1/tracks" },
} as const;

/** One for each asked about, in that order; null for one Spotify does not have. */
const Names = Schema.optionalKey(
  Schema.Array(Schema.NullOr(Schema.Struct({ name: Schema.String })))
);
const SeveralAnswer = Schema.Struct({
  albums: Names,
  episodes: Names,
  shows: Names,
  tracks: Names,
});

interface Called {
  readonly id: string;
  readonly name: string;
}

/** Fails unless Spotify calls each of those things as the call does. */
const areCalled = Effect.fnUntraced(function* areCalled(
  account: string | undefined,
  what: Kind,
  things: readonly Called[]
) {
  const { list, path } = SEVERAL[what];
  const answer = yield* service
    .send({
      account,
      method: "GET",
      path,
      query: { ids: things.map(({ id }) => id).join(",") },
    })
    .pipe(service.as(SeveralAnswer));
  const other = things.find(
    ({ name }, at) => answer[list]?.[at]?.name !== name
  );
  if (other !== undefined) {
    return yield* new NotWhatWasApproved({ id: other.id, what });
  }
});

export const removeFromLibraryLive = implement(
  removeFromLibrary,
  ({ account, items }) =>
    Effect.gen(function* removing() {
      yield* requirePersonApproval(removeFromLibrary);
      for (const { things, what } of byKind(items)) {
        for (const some of Arr.chunksOf(things, SEVERAL[what].most)) {
          yield* areCalled(account, what, some);
        }
      }
      const uris = items.map(({ uri }) => uriOf(uri));
      yield* changeLibrary(account, "DELETE", uris);
      return { uris };
    })
);

/** What the person approving a removal reads. */
export const describeRemoveFromLibraryLive = implementDescription(
  describeRemoveFromLibrary,
  removal.line
);

const ARTIST = "spotify:artist:";

export const followArtistLive = implement(followArtist, ({ account, id }) =>
  changeLibrary(account, "PUT", [`${ARTIST}${id}`]).pipe(Effect.as({ id }))
);

export const unfollowArtistLive = implement(unfollowArtist, ({ account, id }) =>
  changeLibrary(account, "DELETE", [`${ARTIST}${id}`]).pipe(Effect.as({ id }))
);

// Whether a playlist is in the library takes a right every account has.
const PLAYLIST = "spotify:playlist:";

export const checkLibraryLive = implement(
  checkLibrary,
  ({ account, uris: refs }) =>
    Effect.gen(function* checking() {
      const uris = refs.map(uriOf);
      const artists = uris.some((uri) => uri.startsWith(ARTIST));
      const saved = uris.some(
        (uri) => !(uri.startsWith(ARTIST) || uri.startsWith(PLAYLIST))
      );
      yield* requireScope(
        account,
        ...(saved ? (["user-library-read"] as const) : []),
        ...(artists ? (["user-follow-read"] as const) : [])
      );
      // One answer for each URI, in the order they were asked for.
      const answers = yield* service
        .send({
          account,
          method: "GET",
          path: "/v1/me/library/contains",
          query: { uris: uris.join(",") },
        })
        .pipe(service.as(Schema.Array(Schema.Boolean)));
      if (answers.length !== uris.length) {
        return yield* new UnexpectedAnswer({
          reason: "Spotify did not answer for each thing asked about.",
          service: "Spotify",
        });
      }
      return {
        items: uris.map((uri, at) => ({ saved: answers[at] === true, uri })),
      };
    })
);

interface Paging {
  readonly account?: string;
  readonly limit?: number;
  readonly offset?: number;
}

const noted = (kind: string, page: { readonly total: number }) =>
  Effect.gen(function* noting() {
    const log = yield* EvlogLogger;
    log.set({ spotify: { saved: { kind, total: page.total } } });
  });

const query = ({ limit, offset }: Paging) => ({ limit, offset });

// Spotify answers null for a thing it no longer has: such an entry is left out.
const TracksPage = pageOf(
  Schema.Struct({ added_at: Schema.String, track: Schema.NullOr(Track) })
);

export const listSavedTracksLive = implement(listSavedTracks, (input) =>
  requireScope(input.account, "user-library-read").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        method: "GET",
        path: "/v1/me/tracks",
        query: query(input),
      })
    ),
    service.as(TracksPage),
    Effect.tap((page) => noted("tracks", page)),
    Effect.map((page) => ({
      next_offset: nextOffset(page),
      total: page.total,
      tracks: page.items.flatMap(({ added_at, track }) =>
        track === null ? [] : [{ added_at, track }]
      ),
    }))
  )
);

const AlbumsPage = pageOf(
  Schema.Struct({
    added_at: Schema.String,
    album: Schema.NullOr(
      Schema.Struct({ ...Album.fields, artists: Track.fields.artists })
    ),
  })
);

export const listSavedAlbumsLive = implement(listSavedAlbums, (input) =>
  requireScope(input.account, "user-library-read").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        method: "GET",
        path: "/v1/me/albums",
        query: query(input),
      })
    ),
    service.as(AlbumsPage),
    Effect.tap((page) => noted("albums", page)),
    Effect.map((page) => ({
      albums: page.items.flatMap(({ added_at, album }) =>
        album === null ? [] : [{ added_at, album }]
      ),
      next_offset: nextOffset(page),
      total: page.total,
    }))
  )
);

const ShowsPage = pageOf(
  Schema.Struct({ added_at: Schema.String, show: Schema.NullOr(Show) })
);

export const listSavedShowsLive = implement(listSavedShows, (input) =>
  requireScope(input.account, "user-library-read").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        method: "GET",
        path: "/v1/me/shows",
        query: query(input),
      })
    ),
    service.as(ShowsPage),
    Effect.tap((page) => noted("shows", page)),
    Effect.map((page) => ({
      next_offset: nextOffset(page),
      shows: page.items.flatMap(({ added_at, show }) =>
        show === null ? [] : [{ added_at, show }]
      ),
      total: page.total,
    }))
  )
);

const EpisodesPage = pageOf(
  Schema.Struct({ added_at: Schema.String, episode: Schema.NullOr(Episode) })
);

export const listSavedEpisodesLive = implement(listSavedEpisodes, (input) =>
  requireScope(input.account, "user-library-read").pipe(
    Effect.andThen(
      service.send({
        account: input.account,
        method: "GET",
        path: "/v1/me/episodes",
        query: query(input),
      })
    ),
    service.as(EpisodesPage),
    Effect.tap((page) => noted("episodes", page)),
    Effect.map((page) => ({
      episodes: page.items.flatMap(({ added_at, episode }) =>
        episode === null ? [] : [{ added_at, episode }]
      ),
      next_offset: nextOffset(page),
      total: page.total,
    }))
  )
);

export const savedLive = [
  saveToLibraryLive,
  removeFromLibraryLive,
  describeRemoveFromLibraryLive,
  followArtistLive,
  unfollowArtistLive,
  checkLibraryLive,
  listSavedTracksLive,
  listSavedAlbumsLive,
  listSavedShowsLive,
  listSavedEpisodesLive,
] as const;
