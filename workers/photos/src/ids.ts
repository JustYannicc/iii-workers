// The ids and cursors the layer gives out. An id names the library, the backend behind it, the
// account and the backend's own id, so it goes back only where it came from; a cursor carries the
// same, with the backend's own cursor inside, so a page is read on from the library that began it.
import { Effect, Option, Schema } from "effect";

import { BadCursor, ForeignId, MixedLibraries } from "./contracts.ts";
import { idOf, routeTo } from "./route.ts";
import type { Route } from "./route.ts";
import type { BackendAlbum, BackendPhoto } from "./shapes.ts";

/** How an id or a cursor writes the account: `-` for the backend's default. */
const accountOf = (route: Route) => route.account ?? "-";

/** A layer id in its parts; ids are checked against `LayerId` before they reach a handler. */
export const split = (id: string) => {
  const [library = "", backend = "", account = "", ...rest] = id.split(":");
  return { account, backend, library, own: rest.join(":") };
};

/** Whether an id was given out by the library as it is routed now. */
const sameOrigin = (route: Route, parts: ReturnType<typeof split>) =>
  parts.backend === route.worker && parts.account === accountOf(route);

/** The route of the library an id names, refused when it now has another backend or account. */
export const routeOf = (id: string) =>
  Effect.gen(function* routed() {
    const parts = split(id);
    const route = yield* routeTo(parts.library);
    if (!sameOrigin(route, parts)) {
      return yield* new ForeignId({
        id,
        library: parts.library,
        reason: `${parts.library} is now ${route.worker} with account ${accountOf(route)}; the id was given out by ${parts.backend} with account ${parts.account}`,
      });
    }
    return { own: parts.own, route };
  });

export const photoIn = (route: Route) => (photo: BackendPhoto) => ({
  ...photo,
  id: idOf(route, photo.id),
  library: route.name,
});

export const albumIn = (route: Route) => (album: BackendAlbum) => ({
  ...album,
  id: idOf(route, album.id),
  library: route.name,
});

/** Given ids that must all be in one library: its route and their own ids. */
export const oneLibrary = (album: string, photos: readonly string[]) =>
  Effect.gen(function* together() {
    const { own, route } = yield* routeOf(album);
    const theirs = photos.map(split);
    const other = theirs.find(
      (each) => !sameOrigin(route, each) || each.library !== route.name
    );
    if (other !== undefined) {
      return yield* other.library === route.name
        ? new ForeignId({
            id: `${other.library}:${other.backend}:${other.account}:${other.own}`,
            library: other.library,
            reason: `${route.name} is now ${route.worker} with account ${accountOf(route)}`,
          })
        : new MixedLibraries({
            album_library: route.name,
            other_library: other.library,
          });
    }
    return { album: own, photos: theirs.map((each) => each.own), route };
  });

// ── Cursors ──────────────────────────────────────────────────────────────────────────────────

/** What a list a cursor continues was: which list, of which library, album and account. */
const Place = Schema.Struct({
  account: Schema.String,
  album: Schema.optionalKey(Schema.String),
  backend: Schema.String,
  library: Schema.String,
  list: Schema.Literals(["photos", "search", "albums", "libraries"]),
  next: Schema.String,
});
type Where = typeof Place.Type;

/** The function each kind of cursor belongs to. */
const LISTS = {
  albums: "photos::albums::list",
  libraries: "photos::libraries::list",
  photos: "photos::list",
  search: "photos::search",
} as const;

// The backend contract's cursor (backend.ts): printable ASCII without space, quote or backslash.
const BACKEND_CURSOR = /^[\u0021\u0023-\u005B\u005D-\u007E]{1,2048}$/u;

const decodePlace = Schema.decodeUnknownOption(Schema.fromJsonString(Place));

/** The layer's cursor for a backend's `next_cursor` (or, for libraries, an offset). */
export const cursorOf = (
  list: Where["list"],
  route: Route | undefined,
  next: string | null,
  album?: string
) =>
  next === null
    ? null
    : Buffer.from(JSON.stringify(placeOf(list, route, next, album))).toString(
        "base64url"
      );

const placeOf = (
  list: Where["list"],
  route: Route | undefined,
  next: string,
  album: string | undefined
): Where => {
  const place: Where = {
    account: route === undefined ? "" : accountOf(route),
    backend: route?.worker ?? "",
    library: route?.name ?? "",
    list,
    next,
  };
  return album === undefined ? place : { ...place, album };
};

/**
 * Where a cursor goes on: the route of its library and the backend's own cursor, refused when it
 * is not this list's, names another library or album than the call, or the library has changed
 * backend or account since.
 */
export const readCursor = (
  list: Where["list"],
  cursor: string,
  call: {
    readonly library?: string | undefined;
    readonly album?: string | undefined;
  }
) =>
  Effect.gen(function* read() {
    const place = Option.getOrUndefined(
      decodePlace(Buffer.from(cursor, "base64url").toString("utf-8"))
    );
    if (place === undefined || place.list !== list) {
      return yield* new BadCursor({
        reason: `it is not a cursor of ${LISTS[list]}`,
      });
    }
    if (
      (call.library !== undefined && call.library !== place.library) ||
      call.album !== place.album
    ) {
      return yield* new BadCursor({
        reason: "it continues another library or album than this call names",
      });
    }
    if (list === "libraries") {
      return { next: place.next, route: undefined };
    }
    // What the backend gave, unchanged: anything else was not given out by this layer.
    if (!BACKEND_CURSOR.test(place.next)) {
      return yield* new BadCursor({
        reason: "it was not given out by this layer",
      });
    }
    const route = yield* routeTo(place.library);
    if (route.worker !== place.backend || accountOf(route) !== place.account) {
      return yield* new BadCursor({
        reason: `${place.library} has another backend or account since the list began; start it again`,
      });
    }
    return { next: place.next, route };
  });
