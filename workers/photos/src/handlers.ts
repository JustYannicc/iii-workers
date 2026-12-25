// The layer's handlers: route the call, ask the library's backend, and answer in the layer's ids
// and cursors. The wide event names the library and the backend, and counts; never titles, file
// names or descriptions.
import { Clock, Effect, Record } from "effect";
import { CurrentInvocation, EvlogLogger, implement, raise } from "iii-effect";

import {
  add,
  addToAlbum,
  BadCursor,
  createAlbum,
  get,
  getOriginal,
  list,
  listAlbums,
  listLibraries,
  MixedLibraries,
  onAdded,
  removeFromAlbum,
  search,
} from "./contracts.ts";
import type { Added } from "./contracts.ts";
import {
  albumIn,
  cursorOf,
  oneLibrary,
  photoIn,
  readCursor,
  routeOf,
} from "./ids.ts";
import { ask, routeTo } from "./route.ts";
import { settings } from "./settings.ts";
import { LibraryUnavailable, NotOffered } from "./shapes.ts";

// How many a page holds when the caller names no limit; a backend is always told.
const PAGE = 50;

const count = (n: number) =>
  Effect.gen(function* counted() {
    const log = yield* EvlogLogger;
    log.set({ photos: { count: n } });
  });

/** A list's library: the cursor's when it carries one, else the album's or the one named. */
const where = (
  kind: "photos" | "search" | "albums",
  input: {
    readonly cursor?: string | undefined;
    readonly library?: string | undefined;
    readonly album_id?: string | undefined;
  }
) =>
  Effect.gen(function* routed() {
    const album =
      input.album_id === undefined ? undefined : yield* routeOf(input.album_id);
    if (
      album !== undefined &&
      input.library !== undefined &&
      album.route.name !== input.library
    ) {
      return yield* new MixedLibraries({
        album_library: album.route.name,
        other_library: input.library,
      });
    }
    if (input.cursor !== undefined) {
      const at = yield* readCursor(kind, input.cursor, {
        album: album?.own,
        library: input.library ?? album?.route.name,
      });
      if (at.route !== undefined) {
        return { album: album?.own, next: at.next, route: at.route };
      }
    }
    const route = album?.route ?? (yield* routeTo(input.library));
    return { album: album?.own, next: undefined, route };
  });

/**
 * Tells observers, once. A raise that fails is said on the add's wide event with the engine's code,
 * and logged, never the caller's failure: the photo is in the library, and a caller told otherwise
 * would add it again. Within 3 seconds, so the add answers before its caller gives up.
 */
const announce = (event: typeof Added.Type) =>
  raise(onAdded, event, { timeout: "3 seconds" }).pipe(
    Effect.asVoid,
    Effect.catchTag("CallFailed", ({ code, message }) =>
      Effect.gen(function* notRaised() {
        (yield* EvlogLogger).set({ not_raised: { [onAdded.id]: code } });
        yield* Effect.logWarning(
          `${onAdded.id} was not raised (${code}): ${message}`
        );
      })
    )
  );

export const addLive = implement(add, (input) =>
  Effect.gen(function* added() {
    const album =
      input.album_id === undefined ? undefined : yield* routeOf(input.album_id);
    if (
      album !== undefined &&
      input.library !== undefined &&
      album.route.name !== input.library
    ) {
      return yield* new MixedLibraries({
        album_library: album.route.name,
        other_library: input.library,
      });
    }
    const route = album?.route ?? (yield* routeTo(input.library));
    const photo = yield* ask(route, route.functions.add, {
      account: route.account,
      album_id: album?.own,
      description: input.description,
      file: input.file,
      filename: input.filename,
      location: input.location,
      taken_at: input.taken_at,
    }).pipe(Effect.map(photoIn(route)));
    const log = yield* EvlogLogger;
    log.set({ photos: { photo: photo.id } });
    // Who added it is the engine's word for this call's caller, never a field the caller fills.
    yield* announce({
      added_by: (yield* CurrentInvocation)?.caller?.worker ?? null,
      at: new Date(yield* Clock.currentTimeMillis).toISOString(),
      event_id: photo.id,
      library: route.name,
      photo_id: photo.id,
      source: "add",
    });
    return photo;
  })
);

// The engine lets only this worker call a private function, so what it carries is the layer's.
export const onAddedLive = implement(onAdded, Effect.succeed);

export const getLive = implement(get, ({ id }) =>
  Effect.gen(function* got() {
    const { own, route } = yield* routeOf(id);
    return yield* ask(route, route.functions.get, {
      account: route.account,
      id: own,
    }).pipe(Effect.map(photoIn(route)));
  })
);

// The backend contract does not carry it: it refuses, reaching no library.
export const getOriginalLive = implement(getOriginal, () =>
  Effect.fail(
    new NotOffered({
      capability: "a photo's original file",
      route:
        "a library's own function, such as google-photos::media::download for Google Photos",
      why: "not_in_contract",
    })
  )
);

export const listLive = implement(list, (input) =>
  Effect.gen(function* listed() {
    const { album, next, route } = yield* where("photos", input);
    const page = yield* ask(route, route.functions.list, {
      account: route.account,
      album_id: album,
      cursor: next,
      limit: input.limit ?? PAGE,
    });
    yield* count(page.photos.length);
    return {
      next_cursor: cursorOf("photos", route, page.next_cursor, album),
      partial: page.partial,
      photos: page.photos.map(photoIn(route)),
    };
  })
);

export const searchLive = implement(search, (input) =>
  Effect.gen(function* searched() {
    const { next, route } = yield* where("search", input);
    const page = yield* ask(route, route.functions.search, {
      account: route.account,
      cursor: next,
      from: input.from,
      limit: input.limit ?? PAGE,
      text: input.text,
      to: input.to,
      type: input.type,
    });
    yield* count(page.photos.length);
    return {
      next_cursor: cursorOf("search", route, page.next_cursor),
      partial: page.partial,
      photos: page.photos.map(photoIn(route)),
    };
  })
);

export const listAlbumsLive = implement(listAlbums, (input) =>
  Effect.gen(function* listed() {
    const { next, route } = yield* where("albums", input);
    const page = yield* ask(route, route.functions.listAlbums, {
      account: route.account,
      cursor: next,
      limit: input.limit ?? PAGE,
    });
    yield* count(page.albums.length);
    return {
      albums: page.albums.map(albumIn(route)),
      next_cursor: cursorOf("albums", route, page.next_cursor),
      partial: page.partial,
    };
  })
);

export const createAlbumLive = implement(createAlbum, (input) =>
  Effect.gen(function* created() {
    const route = yield* routeTo(input.library);
    return yield* ask(route, route.functions.createAlbum, {
      account: route.account,
      title: input.title,
    }).pipe(Effect.map(albumIn(route)));
  })
);

const members =
  (verb: "addToAlbum" | "removeFromAlbum") =>
  (input: {
    readonly album_id: string;
    readonly photo_ids: readonly string[];
  }) =>
    Effect.gen(function* changed() {
      const { album, photos, route } = yield* oneLibrary(
        input.album_id,
        input.photo_ids
      );
      yield* count(photos.length);
      return yield* ask(route, route.functions[verb], {
        account: route.account,
        album_id: album,
        photo_ids: photos,
      });
    });

export const addToAlbumLive = implement(addToAlbum, members("addToAlbum"));
export const removeFromAlbumLive = implement(
  removeFromAlbum,
  members("removeFromAlbum")
);

export const listLibrariesLive = implement(listLibraries, (input) =>
  Effect.gen(function* libraries() {
    // The same settings every other call routes on, so never the defaults before they are read.
    if (!(yield* settings.loaded)) {
      return yield* new LibraryUnavailable({
        reason:
          "photos has no settings it accepted yet: they may still be loading, or the stored ones were refused (photos::on-config-change shows why)",
      });
    }
    const current = yield* settings.get;
    const from =
      input.cursor === undefined
        ? 0
        : Number((yield* readCursor("libraries", input.cursor, {})).next);
    if (!Number.isSafeInteger(from) || from < 0) {
      return yield* new BadCursor({
        reason: "it is not a cursor of photos::libraries::list",
      });
    }
    const limit = input.limit ?? 100;
    const all = Record.toEntries(current.libraries).toSorted(([a], [b]) =>
      a.localeCompare(b)
    );
    const page = all.slice(from, from + limit);
    return {
      default: current.default,
      libraries: page.map(([name, entry]) => ({
        account: entry.account ?? null,
        backend: entry.backend,
        name,
      })),
      next_cursor: cursorOf(
        "libraries",
        undefined,
        from + limit < all.length ? String(from + limit) : null
      ),
    };
  })
);
