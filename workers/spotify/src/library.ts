import { given } from "connect/service";
// The catalog and the playlists: each handler is one request through connect, decoded with the
// shapes this worker stands behind.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { opensToNobody } from "./asks-first.ts";
import {
  addPlaylistItems,
  createPlaylist,
  getPlaylist,
  listPlaylistItems,
  listPlaylists,
  removePlaylist,
  removePlaylistItems,
  reorderPlaylistItems,
  replacePlaylistItems,
  search,
  Snapshot,
  updatePlaylist,
} from "./contracts.ts";
import { service } from "./service.ts";
import {
  Album,
  Artist,
  nextOffset,
  pageOf,
  PlaylistAnswer,
  PlaylistItemAnswer,
  playlistItemOf,
  playlistOf,
  Track,
  TRACKS_AND_EPISODES,
  uriOf,
} from "./shapes.ts";

/** A playlist, by its id. */
const playlist = (id: string) => ({
  params: { id },
  path: "/v1/playlists/{id}",
});

// Spotify's search answers with null in place of a playlist it will not show; those are skipped.
const SearchAnswer = Schema.Struct({
  albums: Schema.optionalKey(pageOf(Album)),
  artists: Schema.optionalKey(pageOf(Artist)),
  playlists: Schema.optionalKey(pageOf(Schema.NullOr(PlaylistAnswer))),
  tracks: Schema.optionalKey(pageOf(Track)),
});

const PlaylistPage = pageOf(PlaylistAnswer);
const PlaylistItemPage = pageOf(PlaylistItemAnswer);

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searchHandler() {
    const log = yield* EvlogLogger;
    const types = input.types ?? ["track"];
    const found = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: "/v1/search",
        query: {
          limit: input.limit,
          offset: input.offset,
          q: input.query,
          type: types.join(","),
        },
      })
      .pipe(service.as(SearchAnswer));
    const playlists = found.playlists?.items.flatMap((item) =>
      item === null ? [] : [playlistOf(item)]
    );
    log.set({
      spotify: {
        found: {
          albums: found.albums?.items.length,
          artists: found.artists?.items.length,
          playlists: playlists?.length,
          tracks: found.tracks?.items.length,
        },
        types,
      },
    });
    return {
      ...(found.albums === undefined ? {} : { albums: found.albums.items }),
      ...(found.artists === undefined ? {} : { artists: found.artists.items }),
      ...(playlists === undefined ? {} : { playlists }),
      ...(found.tracks === undefined ? {} : { tracks: found.tracks.items }),
    };
  })
);

export const listPlaylistsLive = implement(
  listPlaylists,
  ({ account, limit, offset }) =>
    Effect.gen(function* listPlaylistsHandler() {
      const log = yield* EvlogLogger;
      const page = yield* service
        .send({
          account,
          method: "GET",
          path: "/v1/me/playlists",
          query: { limit, offset },
        })
        .pipe(service.as(PlaylistPage));
      log.set({ spotify: { playlists: page.items.length, total: page.total } });
      return {
        next_offset: nextOffset(page),
        playlists: page.items.map(playlistOf),
        total: page.total,
      };
    })
);

export const getPlaylistLive = implement(getPlaylist, ({ account, id }) =>
  service
    .send({ account, method: "GET", ...playlist(id) })
    .pipe(service.as(PlaylistAnswer), Effect.map(playlistOf))
);

export const createPlaylistLive = implement(
  createPlaylist,
  ({ account, ...fields }) =>
    Effect.gen(function* createPlaylistHandler() {
      const log = yield* EvlogLogger;
      yield* opensToNobody(fields);
      const created = yield* service
        .send({
          account,
          // Spotify makes a playlist public unless told otherwise; this worker makes it private.
          body: given({ ...fields, public: false }),
          method: "POST",
          path: "/v1/me/playlists",
        })
        .pipe(service.as(PlaylistAnswer), Effect.map(playlistOf));
      log.set({ spotify: { playlist: created.id } });
      return created;
    })
);

/** Changes a playlist's details. Spotify answers with nothing. */
export const sendPlaylistChange = (
  account: string | undefined,
  id: string,
  changes: Omit<typeof updatePlaylist.input.Type, "account" | "id">
) =>
  service
    .send({
      account,
      body: given(changes),
      method: "PUT",
      params: { playlist: id },
      path: "/v1/playlists/{playlist}",
    })
    .pipe(Effect.as({ id }));

export const updatePlaylistLive = implement(
  updatePlaylist,
  ({ account, id, ...changes }) =>
    opensToNobody(changes, { id }).pipe(
      Effect.andThen(sendPlaylistChange(account, id, changes))
    )
);

export const removePlaylistLive = implement(removePlaylist, ({ account, id }) =>
  service
    .send({
      account,
      method: "DELETE",
      path: "/v1/me/library",
      query: { uris: `spotify:playlist:${id}` },
    })
    .pipe(Effect.as({ id }))
);

export const listPlaylistItemsLive = implement(
  listPlaylistItems,
  ({ account, id, limit, offset }) =>
    Effect.gen(function* listPlaylistItemsHandler() {
      const log = yield* EvlogLogger;
      const page = yield* service
        .send({
          account,
          method: "GET",
          params: { id },
          path: "/v1/playlists/{id}/items",
          query: { additional_types: TRACKS_AND_EPISODES, limit, offset },
        })
        .pipe(service.as(PlaylistItemPage));
      log.set({ spotify: { items: page.items.length, playlist: id } });
      return {
        items: page.items.map(playlistItemOf),
        next_offset: nextOffset(page),
        total: page.total,
      };
    })
);

// A change to a playlist's items answers with the playlist's new version.
const change = (
  account: string | undefined,
  id: string,
  method: "POST" | "PUT" | "DELETE",
  body: Readonly<Record<string, unknown>>
) =>
  Effect.gen(function* changeItems() {
    const log = yield* EvlogLogger;
    const changed = yield* service
      .send({
        account,
        body: given(body),
        method,
        params: { id },
        path: "/v1/playlists/{id}/items",
      })
      .pipe(service.as(Snapshot));
    log.set({ spotify: { playlist: id, snapshot: changed.snapshot_id } });
    return changed;
  });

export const addPlaylistItemsLive = implement(
  addPlaylistItems,
  ({ account, id, position, uris }) =>
    change(account, id, "POST", { position, uris: uris.map(uriOf) })
);

export const reorderPlaylistItemsLive = implement(
  reorderPlaylistItems,
  ({ account, id, ...move }) => change(account, id, "PUT", move)
);

export const replacePlaylistItemsLive = implement(
  replacePlaylistItems,
  ({ account, id, uris }) =>
    change(account, id, "PUT", { uris: uris.map(uriOf) })
);

export const removePlaylistItemsLive = implement(
  removePlaylistItems,
  ({ account, id, snapshot_id, uris }) =>
    change(account, id, "DELETE", {
      items: uris.map((uri) => ({ uri: uriOf(uri) })),
      snapshot_id,
    })
);
