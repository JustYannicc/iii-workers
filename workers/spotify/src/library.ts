import { given, UnexpectedAnswer } from "connect/service";
// The catalog and the playlists: each handler is one request through connect, decoded with the
// shapes this worker stands behind.
import { Effect, Schema } from "effect";
import type { Types } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { implementDescription, requirePersonApproval } from "person-approval";

import {
  accessOf,
  AsksFirst,
  fieldsOf,
  REMOVE_FOLLOWED,
  SET_ACCESS,
} from "./access.ts";
import {
  addPlaylistItems,
  createPlaylist,
  describeReplacePlaylistItems,
  getPlaylist,
  itemsSwap,
  listPlaylistItems,
  listPlaylists,
  NotWhatWasApproved,
  removePlaylist,
  removePlaylistItems,
  reorderPlaylistItems,
  replacePlaylistItems,
  search,
  SearchType,
  Snapshot,
  updatePlaylist,
  USUAL_PLAYLISTS,
  USUAL_SEARCH,
} from "./contracts.ts";
import { OtherAccess } from "./other-access.ts";
import { service } from "./service.ts";
import {
  Owner,
  Album,
  Artist,
  LAST_SEARCH_OFFSET,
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

/** The person's playlists; Spotify leaves an entry empty for one it does not hand on. */
const PlaylistPage = pageOf(Schema.NullOr(PlaylistAnswer));
const PlaylistItemPage = pageOf(PlaylistItemAnswer);

/** Skip an empty page that says more follow by the requested limit so the offset advances. */
const afterPage = (
  page: Parameters<typeof nextOffset>[0] & { readonly total: number },
  limit: number
) => {
  if (page.next === null || page.items.length > 0) {
    return nextOffset(page);
  }
  const after = page.offset + limit;
  return after < page.total ? after : null;
};

/** Where Spotify's own link to the next page starts, when it can be read and goes on. */
const linkedOffset = ({
  next,
  offset,
}: {
  readonly next: string | null;
  readonly offset: number;
}) => {
  if (next === null || !URL.canParse(next)) {
    return;
  }
  const linked = Number(new URL(next).searchParams.get("offset"));
  return Number.isSafeInteger(linked) && linked > offset ? linked : undefined;
};

const searchPages = (found: typeof SearchAnswer.Type, limit: number) => {
  const pages: Types.Mutable<(typeof search.output.Type)["pages"]> = {};
  for (const kind of SearchType.literals) {
    const page = found[`${kind}s`];
    if (page === undefined) {
      continue;
    }
    const next = linkedOffset(page) ?? afterPage(page, limit);
    pages[kind] = {
      more: page.next !== null || page.offset + page.items.length < page.total,
      next_offset: next !== null && next <= LAST_SEARCH_OFFSET ? next : null,
      total: page.total,
    };
  }
  return pages;
};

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
    const left_out =
      (found.playlists?.items.length ?? 0) - (playlists?.length ?? 0);
    const pages = searchPages(found, input.limit ?? USUAL_SEARCH);
    log.set({
      spotify: {
        found: {
          albums: found.albums?.items.length,
          artists: found.artists?.items.length,
          playlists: playlists?.length,
          tracks: found.tracks?.items.length,
        },
        left_out,
        pages,
        types,
      },
    });
    return {
      left_out,
      pages,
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
      const playlists = page.items.flatMap((item) =>
        item === null ? [] : [playlistOf(item)]
      );
      const left_out = page.items.length - playlists.length;
      log.set({
        spotify: { left_out, playlists: playlists.length, total: page.total },
      });
      return {
        left_out,
        next_offset: afterPage(page, limit ?? USUAL_PLAYLISTS),
        playlists,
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
        return yield* new AsksFirst({
          function_id: SET_ACCESS,
          reason: "access",
        });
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
        return yield* new AsksFirst({
          function_id: SET_ACCESS,
          id,
          reason: "access",
        });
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

/** A page of the person's playlists, where Spotify may leave out what one is called or whose it is. */
const SparsePage = pageOf(
  Schema.NullOr(
    Schema.Struct({
      id: Schema.String,
      name: Schema.optionalKey(Schema.NullOr(Schema.String)),
      owner: Schema.optionalKey(Schema.NullOr(Owner)),
    })
  )
);

/** Most playlists Spotify gives in one page. */
const PAGE = 50;

/** That playlist as the person's own list has it; undefined when it is not there. */
const inTheirList = Effect.fnUntraced(function* inTheirList(
  account: string,
  id: string
) {
  let offset: number | null = 0;
  let found: (typeof SparsePage.Type)["items"][number] | undefined;
  while (offset !== null && !found) {
    const page: typeof SparsePage.Type = yield* service
      .send({
        account,
        method: "GET",
        path: "/v1/me/playlists",
        query: { limit: PAGE, offset },
      })
      .pipe(service.as(SparsePage));
    found = page.items.find((item) => item?.id === id);
    offset = nextOffset(page);
    if (page.items.length === 0 && offset !== null) {
      // It says that more follows, and gives nothing: whether the playlist is there is not known.
      return yield* new UnexpectedAnswer({
        reason: "a page of playlists is empty, though Spotify says more follow",
        service: "Spotify",
      });
    }
  }
  return found;
});

/** How Spotify answers for a playlist it does not let apps read, such as most it makes itself. */
const NOT_READ = new Set([403, 404]);

/**
 * What a playlist is called, whether it is the person's own, and the account that says so. One that
 * Spotify does not let apps read is looked for in the person's own list, which may still name it.
 * Without a name or an owner there too, both are unknown: a name alone could be the person's own.
 */
export const whosePlaylist = Effect.fnUntraced(function* whosePlaylist(
  named: string | undefined,
  id: string
) {
  const { account, identity } = yield* service.find(named);
  const found = yield* readPlaylist(account, id).pipe(
    Effect.catchTag("ServiceRefused", (refused) =>
      NOT_READ.has(refused.status)
        ? inTheirList(account, id)
        : Effect.fail(refused)
    )
  );
  const owner = found?.owner?.id;
  if (owner === identity.id) {
    return { account, name: found?.name ?? null, whose: "theirs" } as const;
  }
  const name = found?.name ?? "";
  return owner === undefined || name === ""
    ? ({ account, name: null, whose: "unknown" } as const)
    : ({ account, name, whose: "somebody_elses" } as const);
});

/** Takes a playlist out of the library, whosever it is. Spotify answers with nothing. */
export const sendPlaylistRemoval = (account: string, id: string) =>
  service
    .send({
      account,
      method: "DELETE",
      path: "/v1/me/library",
      query: { uris: `spotify:playlist:${id}` },
    })
    .pipe(Effect.as({ id }));

export const removePlaylistLive = implement(removePlaylist, (input) =>
  Effect.gen(function* removing() {
    const { id } = input;
    const { account, whose } = yield* whosePlaylist(input.account, id);
    if (whose !== "theirs") {
      return yield* new AsksFirst({
        function_id: REMOVE_FOLLOWED,
        id,
        reason: whose === "unknown" ? "not_named" : "not_theirs",
      });
    }
    return yield* sendPlaylistRemoval(account, id);
  })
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
      yield* requirePersonApproval(replacePlaylistItems);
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

/** What the person approving a replacement reads. */
export const describeReplacePlaylistItemsLive = implementDescription(
  describeReplacePlaylistItems,
  itemsSwap.line
);

export const removePlaylistItemsLive = implement(
  removePlaylistItems,
  ({ account, id, snapshot_id, uris }) =>
    change(account, id, "DELETE", {
      items: uris.map((uri) => ({ uri: uriOf(uri) })),
      snapshot_id,
    })
);
