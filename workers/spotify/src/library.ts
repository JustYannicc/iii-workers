import { given } from "connect/service";
// The catalog and the playlists: each handler is one request through connect, decoded with the
// shapes this worker stands behind.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription } from "person-approval";

import { accessOf, AsksFirst, fieldsOf, SET_ACCESS } from "./access.ts";
import {
  addPlaylistItems,
  createPlaylist,
  describeReplacePlaylistItems,
  getPlaylist,
  listPlaylistItems,
  listPlaylists,
  NotWhatWasApproved,
  removePlaylist,
  removePlaylistItems,
  reorderPlaylistItems,
  replacePlaylistItems,
  search,
  Snapshot,
  updatePlaylist,
} from "./contracts.ts";
import { OtherAccess } from "./other-access.ts";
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
import type { Playlist } from "./shapes.ts";
import { fitted, quoted } from "./words.ts";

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

export const readPlaylist = (account: string | undefined, id: string) =>
  service
    .send({ account, method: "GET", ...playlist(id) })
    .pipe(service.as(PlaylistAnswer), Effect.map(playlistOf));

export const getPlaylistLive = implement(getPlaylist, ({ account, id }) =>
  readPlaylist(account, id)
);

/** Changes a playlist's details. Spotify answers with nothing. */
export const sendPlaylistChange = (
  account: string | undefined,
  id: string,
  changes: {
    readonly collaborative?: boolean;
    readonly description?: string;
    readonly name?: string;
    readonly public?: boolean;
  }
) =>
  service
    .send({
      account,
      body: given(changes),
      method: "PUT",
      ...playlist(id),
    })
    .pipe(Effect.as({ id }));

/** What Spotify says of a playlist's access once a change is out: unknown when it cannot be read. */
export const accessAfter = (account: string | undefined, id: string) =>
  readPlaylist(account, id).pipe(
    Effect.map(accessOf),
    Effect.orElseSucceed(() => "unknown" as const)
  );

/**
 * Holds a new playlist to private. Spotify's answer to making one is no proof, so it is read again;
 * unless both say that it is private it is closed and looked at once more, also when the answer to
 * closing it is lost, and this fails when it is not private then.
 */
const keptPrivate = Effect.fnUntraced(function* keptPrivate(
  account: string | undefined,
  made: Playlist
) {
  const { id } = made;
  const log = yield* EvlogLogger;
  const answered = accessOf(made);
  const seen = yield* accessAfter(account, id);
  if (seen === "private" && answered === "private") {
    return;
  }
  const known = seen === "unknown" && answered !== "private" ? answered : seen;
  log.set({ spotify: { left_open: known } });
  const refused = yield* sendPlaylistChange(
    account,
    id,
    fieldsOf("private")
  ).pipe(
    Effect.as(false),
    Effect.catch((error) => {
      log.set({ spotify: { closing: error._tag } });
      // Only a 4xx says that it was not done: after a redirect or from 500 on, nobody can tell.
      return Effect.succeed(
        error._tag === "ServiceRefused" &&
          error.status >= 400 &&
          error.status < 500
      );
    })
  );
  const after = yield* accessAfter(account, id);
  // Spotify refused to close it, so what was known of it still holds when it cannot be read.
  const access = after === "unknown" && refused ? known : after;
  if (access !== "private") {
    return yield* new OtherAccess({ access, id, made: true });
  }
});

export const createPlaylistLive = implement(
  createPlaylist,
  ({ account, ...fields }) =>
    Effect.gen(function* createPlaylistHandler() {
      const log = yield* EvlogLogger;
      if (fields.public === true || fields.collaborative === true) {
        return yield* new AsksFirst({ function_id: SET_ACCESS });
      }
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
      yield* keptPrivate(account, created);
      return { ...created, collaborative: false, public: false };
    })
);

export const updatePlaylistLive = implement(
  updatePlaylist,
  ({ account, collaborative, id, public: shown, ...words }) =>
    Effect.gen(function* updating() {
      if (collaborative !== undefined || shown !== undefined) {
        return yield* new AsksFirst({ function_id: SET_ACCESS, id });
      }
      const now = yield* readPlaylist(account, id);
      yield* sendPlaylistChange(account, id, words);
      return {
        before: given({
          description:
            words.description === undefined ? undefined : now.description,
          name: words.name === undefined ? undefined : now.name,
        }),
        id,
      };
    })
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
  ({ account, id, items_now, name_now, snapshot_id, uris }) =>
    Effect.gen(function* replacing() {
      const now = yield* readPlaylist(account, id);
      // The version too: the items can change while the person decides, and their number stay.
      if (
        now.name !== name_now ||
        now.items_total !== items_now ||
        now.snapshot_id !== snapshot_id
      ) {
        return yield* new NotWhatWasApproved({ id, what: "playlist" });
      }
      return yield* change(account, id, "PUT", { uris: uris.map(uriOf) });
    })
);

/** What becomes of a playlist whose items are replaced. */
const swapped = (items: number | null, coming: number, named: string) => {
  if (items === 0) {
    return coming === 0
      ? `Leave ${named} empty, as it is now`
      : `Put ${coming} in ${named}, which is empty now`;
  }
  const all =
    items === null
      ? "every song and episode, however many,"
      : `all ${items} songs and episodes`;
  return `Take ${items === 1 ? "the one song or episode" : all} out of ${named} and ${coming === 0 ? "leave it empty" : `put ${coming} in`}. For 30 days you can bring back what was in it from its History in Spotify's phone app`;
};

/** What the person reads where the deployment asks before the items are replaced. */
export const describeReplacePlaylistItemsLive = implementDescription(
  describeReplacePlaylistItems,
  ({
    account,
    id,
    items_now,
    name_now,
    uris,
  }: typeof replacePlaylistItems.input.Type) =>
    fitted(
      (most) =>
        swapped(
          items_now,
          uris.length,
          `the Spotify playlist ${quoted(name_now, most)}`
        ),
      account,
      id
    )
);

export const removePlaylistItemsLive = implement(
  removePlaylistItems,
  ({ account, id, snapshot_id, uris }) =>
    change(account, id, "DELETE", {
      items: uris.map((uri) => ({ uri: uriOf(uri) })),
      snapshot_id,
    })
);
