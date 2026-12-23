// The person's library: one request each. Spotify takes what to save, remove or look up as URIs in
// the query, and answers a change with nothing.
import { UnexpectedAnswer } from "connect/service";
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription } from "person-approval";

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
import { fitted, listed } from "./words.ts";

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

const KINDS = ["album", "episode", "show", "track"] as const;
/** What a URI of something savable names; the contract takes no other kind. */
const kindOf = (uri: string) =>
  KINDS.find((kind) => uri.startsWith(`spotify:${kind}:`)) ?? "track";

/** Where Spotify reads each, one at a time: it took reading several away in February 2026. */
const PATHS = {
  album: "/v1/albums/{id}",
  episode: "/v1/episodes/{id}",
  show: "/v1/shows/{id}",
  track: "/v1/tracks/{id}",
} as const;

/** Reads at once, so that forty names do not take forty turns. */
const AT_ONCE = 4;

/** Fails unless Spotify calls the thing so. */
const isCalled = Effect.fnUntraced(function* isCalled(
  account: string | undefined,
  uri: string,
  name: string
) {
  const what = kindOf(uri);
  const id = uri.slice(uri.lastIndexOf(":") + 1);
  const found = yield* service
    .send({ account, method: "GET", params: { id }, path: PATHS[what] })
    .pipe(service.as(Schema.Struct({ name: Schema.String })));
  if (found.name !== name) {
    return yield* new NotWhatWasApproved({ id, what });
  }
});

export const removeFromLibraryLive = implement(
  removeFromLibrary,
  ({ account, items }) =>
    Effect.gen(function* removing() {
      yield* Effect.forEach(
        items,
        ({ name_now, uri }) => isCalled(account, uriOf(uri), name_now),
        { concurrency: AT_ONCE, discard: true }
      );
      const uris = items.map(({ uri }) => uriOf(uri));
      yield* changeLibrary(account, "DELETE", uris);
      return { uris };
    })
);

/** What the person reads where the deployment asks before a removal. */
export const describeRemoveFromLibraryLive = implementDescription(
  describeRemoveFromLibrary,
  ({ account, items }: typeof removeFromLibrary.input.Type) =>
    fitted((most) => {
      const names = listed(
        items.map(({ name_now }) => name_now),
        most
      );
      return items.length === 1
        ? `Take ${names} out of your Spotify library. When it was saved is lost: saving it again gives it a new date`
        : `Take ${items.length} things out of your Spotify library: ${names}. When they were saved is lost: saving them again gives them a new date`;
    }, account)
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
