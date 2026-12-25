// What stands in a space, by its id: what it is called, which space it is in, and what is under it.
// A title alone is no name, since every space can have one page of it, so a line says both.
import { listAt, one, several, textAt, valueAt, whole } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { foundTitle } from "../storage.ts";
import { DRAFT, TRASHED, wherever } from "../written.ts";
import type { WrittenPlace } from "../written.ts";
import { all, has, idAt, known, maybe, oneOf, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

/** Where v2 keeps each kind of thing, by the word its functions' names have for it. */
export const PLACES = {
  "blog-post": "blogposts",
  database: "databases",
  folder: "folders",
  page: "pages",
  slide: "slides",
  "smart-link": "embeds",
  whiteboard: "whiteboards",
} as const;
export type Kind = keyof typeof PLACES;
type Place = (typeof PLACES)[Kind];

const Thing = Schema.Struct({
  id: text,
  ownerId: text,
  parentId: text,
  spaceId: text,
  status: text,
  title: text,
  version: maybe(Schema.Struct({ number: maybe(Schema.Int) })),
});
type ThingNow = typeof Thing.Type;

const get = (
  at: Site,
  place: Place,
  id: string,
  query: Readonly<Record<string, string>> = {}
) =>
  at
    .send({
      method: "GET",
      params: { id, place },
      path: `${at.v2}/{place}/{id}`,
      query,
    })
    .pipe(service.as(Thing));

const isWritten = (place: Place): place is WrittenPlace =>
  place === "pages" || place === "blogposts";
/** A thing by its place and id; a page or a post also where only a draft of it is, or the trash. */
const getAny = (at: Site, place: Place, id: string) =>
  isWritten(place)
    ? wherever(place, (state) => get(at, place, id, state))
    : get(at, place, id);

/** Which kind of thing Confluence says an id is of. */
const PLACE_OF_TYPE: ReadonlyMap<string, Place> = new Map([
  ["blogpost", "blogposts"],
  ["database", "databases"],
  ["embed", "embeds"],
  ["folder", "folders"],
  ["page", "pages"],
  ["whiteboard", "whiteboards"],
]);

/** Where v2 keeps whatever has this id; undefined for a kind a line has no word for. */
export const placeOf = (at: Site, id: string) =>
  at
    .send({
      body: { contentIds: [id] },
      method: "POST",
      path: `${at.v2}/content/convert-ids-to-types`,
      reads: true,
    })
    .pipe(
      service.as(Schema.Struct({ results: maybe(Schema.JsonObject) })),
      Effect.map(({ results }) =>
        PLACE_OF_TYPE.get(textAt(results ?? undefined, id) ?? "")
      )
    );

/** Whatever has this id, whichever kind it is; undefined for one a line has no word for. */
export const thingById = (at: Site, id: string) =>
  placeOf(at, id).pipe(
    Effect.flatMap((place) =>
      place === undefined ? Effect.succeed(undefined) : getAny(at, place, id)
    )
  );

const NamedSpace = Schema.Struct({ id: text, key: text, name: text });

export const spaceById = (at: Site, id: string) =>
  at
    .send({ method: "GET", params: { id }, path: `${at.v2}/spaces/{id}` })
    .pipe(service.as(NamedSpace));

/** The space with exactly this key. */
export const spaceByKey = (at: Site, key: string) =>
  at
    .send({ method: "GET", path: `${at.v2}/spaces`, query: { keys: key } })
    .pipe(
      service.as(Schema.Struct({ results: maybe(Schema.Array(NamedSpace)) })),
      Effect.map(({ results }) => results?.find((space) => space.key === key))
    );

const NUMBER = /^\d+$/u;

/** The space a call names by its id or its key, a number read as an id wherever one is taken. */
export const spaceByRef = (at: Site, ref: string) =>
  NUMBER.test(ref) ? spaceById(at, ref) : spaceByKey(at, ref);

/** How a call's thing is read: its id at `field`, its state where the call says one. */
type Reading = (
  at: Site,
  given: Given
) => Effect.Effect<ThingNow | undefined, Fails, Needs>;

/** A page or a post as a call means it: a call that purges or discards says which one it means. */
const readWritten = (at: Site, given: Given, kind: Kind, field: string) => {
  const place = PLACES[kind];
  const id = idAt(given, field);
  if (valueAt(given, "purge") === true) {
    return get(at, place, id, TRASHED);
  }
  return valueAt(given, "draft") === true
    ? get(at, place, id, DRAFT)
    : getAny(at, place, id);
};

export const read =
  (kind: Kind, field = "id"): Reading =>
  (at, given) =>
    kind === "page" || kind === "blog-post"
      ? readWritten(at, given, kind, field)
      : get(at, PLACES[kind], idAt(given, field));

const Found = Schema.Struct({
  results: maybe(
    Schema.Array(
      Schema.Struct({
        content: maybe(Schema.Struct({ id: text })),
        resultGlobalContainer: maybe(Schema.Struct({ title: text })),
        title: text,
      })
    )
  ),
});
const AN_ID = /^\d+$/u;
/** What the search says of a thing: the one place that has a slide deck's title and its space. */
const searched = (at: Site, given: Given) => {
  const id = idAt(given, "id");
  return AN_ID.test(id)
    ? at
        .send({
          method: "GET",
          path: `${at.v1}/search`,
          query: { cql: `id = ${id}` },
        })
        .pipe(
          service.as(Found),
          Effect.map(({ results }) =>
            results?.find(({ content }) => content?.id === id)
          )
        )
    : Effect.succeed(undefined);
};
const BY_SEARCH =
  "as confluence::content::search answers it for the cql id = <its id>. Atlassian's API has no other way to read it; what the search does not find is not changed.";
/** The two names of a slide deck. */
export const slideNames: Readonly<Record<"space" | "title", Reads>> = {
  space: one({
    description: `The name of the space it is in now, ${BY_SEARCH}`,
    of: [],
    read: (given, at) =>
      searched(at, given).pipe(
        Effect.map((found) => known(found?.resultGlobalContainer?.title))
      ),
  }),
  title: one({
    description: `What it is called now, ${BY_SEARCH}`,
    of: ["id"],
    read: (given, at) =>
      searched(at, given).pipe(
        Effect.map((found) => {
          const title = known(found?.title);
          return title === undefined ? undefined : foundTitle(title);
        })
      ),
  }),
};

/** The open draft of a page, where the call can mean nothing else. */
export const readDraft =
  (field: string): Reading =>
  (at, given) =>
    get(at, "pages", idAt(given, field), DRAFT);

/** The same for an id that can be of any kind. */
export const readAny =
  (field = "id"): Reading =>
  (at, given) =>
    thingById(at, idAt(given, field));

/** What it is called now, and the space it is in: the two names nearly every line has. */
export const titled = (
  reading: Reading,
  of: readonly string[] = ["id"]
): Readonly<Record<"space" | "title", Reads>> => ({
  space: one({
    description: "The name of the space it is in now.",
    of: [],
    read: (given, at) =>
      reading(at, given).pipe(
        Effect.flatMap((thing) => {
          const id = known(thing?.spaceId);
          return id === undefined
            ? Effect.succeed(undefined)
            : spaceById(at, id).pipe(Effect.map(({ name }) => known(name)));
        })
      ),
  }),
  title: one({
    description: "What it is called now.",
    of,
    read: (given, at) =>
      reading(at, given).pipe(Effect.map((thing) => known(thing?.title))),
  }),
});

/** One of the things a reading says of it, such as its status. */
export const saying = (
  description: string,
  reading: Reading,
  says: (thing: ThingNow) => string | undefined
): Reads =>
  one({
    description,
    of: [],
    read: (given, at) =>
      reading(at, given).pipe(
        Effect.map((thing) => (thing === undefined ? undefined : says(thing)))
      ),
  });

/** What it goes under, by the id in `field`, which can be of any kind. */
export const parentTitle = (field = "body.parentId") =>
  oneOf("What it goes under is called now.", field, (at, id) =>
    thingById(at, id).pipe(Effect.map((thing) => known(thing?.title)))
  );

export const spaceOfId = (field = "body.spaceId") =>
  oneOf("The space's name.", field, (at, id) =>
    spaceById(at, id).pipe(Effect.map(({ name }) => known(name)))
  );

export const spaceOfKey = (field = "spaceKey") =>
  oneOf("The space's name.", field, (at, key) =>
    spaceByKey(at, key).pipe(Effect.map((space) => known(space?.name)))
  );

const Listed = Schema.Struct({
  _links: maybe(Schema.Struct({ next: text })),
  results: maybe(Schema.Array(Schema.Json)),
});
const MOST = 250;

/** How many a list holds, in words that stay true when it goes on. */
const counted = (list: typeof Listed.Type) => {
  const found = list.results ?? undefined;
  if (found === undefined) {
    return;
  }
  return known(list._links?.next) === undefined
    ? String(found.length)
    : `more than ${found.length}`;
};

/** How many things stand directly under one thing. */
const countUnder = (at: Site, place: Place, id: string) =>
  at
    .send({
      method: "GET",
      params: { id, place },
      path: `${at.v2}/{place}/{id}/direct-children`,
      query: { limit: MOST },
    })
    .pipe(service.as(Listed), Effect.map(counted));

const notGone = (given: Given) =>
  valueAt(given, "purge") !== true && valueAt(given, "draft") !== true;

/** How many things move up when this one goes: none for a draft or what is already in the trash. */
export const under = (kind: Kind): Reads =>
  one({
    description: `How many things stand directly under it: the length of the list confluence::api::get-${kind}-direct-children answers with limit ${MOST}, or "more than ${MOST}" when it goes on.`,
    of: [],
    read: (given, at) => countUnder(at, PLACES[kind], idAt(given, "id")),
    when: notGone,
  });

const DEEPEST = 10;

/** How many things go along with a page, at every depth Confluence lists. */
export const below = (field: string): Reads =>
  one({
    description: `How many things stand under it in all: the length of the list confluence::api::get-page-descendants answers with limit ${MOST} and depth ${DEEPEST}, or "more than ${MOST}" when it goes on.`,
    of: [],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: { id: idAt(given, field) },
          path: `${at.v2}/pages/{id}/descendants`,
          query: { depth: DEEPEST, limit: MOST },
        })
        .pipe(service.as(Listed), Effect.map(counted)),
  });

const pagesOf = (given: Given) =>
  listAt(given, "body", "pages").map((page) => textAt(page, "id") ?? "");

const ofPages = (
  description: string,
  of: readonly string[],
  each: (
    at: Site,
    id: string
  ) => Effect.Effect<string | undefined, Fails, Needs>
): Reads =>
  several({
    count: (given) => pagesOf(given).length,
    description: `${description}, in the order of the call.`,
    of,
    read: (given, at) =>
      Effect.forEach(pagesOf(given), (id) => each(at, id)).pipe(
        Effect.map(all)
      ),
  });

/** The pages one call archives: each title, its space, and how many things it leaves behind. */
export const manyPages = {
  spaces: ofPages("The name of the space each page is in", [], (at, id) =>
    get(at, "pages", id).pipe(
      Effect.flatMap(({ spaceId }) =>
        known(spaceId) === undefined
          ? Effect.succeed(undefined)
          : spaceById(at, spaceId ?? "").pipe(
              Effect.map(({ name }) => known(name))
            )
      )
    )
  ),
  titles: ofPages("The title of each page", ["body.pages.id"], (at, id) =>
    get(at, "pages", id).pipe(Effect.map(({ title }) => known(title)))
  ),
  under: ofPages(
    `How many things stand directly under each page, as confluence::api::get-page-direct-children lists them with limit ${MOST}, or "more than ${MOST}"`,
    [],
    (at, id) => countUnder(at, "pages", id)
  ),
};

/** Where a copy or a move ends: a space by key, or something by id. */
export const placeAt = (field: string, isSpace: (given: Given) => boolean) =>
  one<Site, Fails, Needs>({
    description: "What the page or the space it goes to is called now.",
    of: [field],
    read: (given, at) =>
      isSpace(given)
        ? spaceByKey(at, idAt(given, field)).pipe(
            Effect.map((space) => known(space?.name))
          )
        : thingById(at, idAt(given, field)).pipe(
            Effect.map((thing) => known(thing?.title))
          ),
    when: has(field),
  });

/** What a call says of the space something goes to when that is the one it is in. */
export const SAME = "the same space";
/** That space in a line, whose name does not have to stand there twice. */
export const inSpace = (name: string) =>
  name === SAME ? ` in ${SAME}` : ` in ${whole(name)}`;

/** The space that place is in, which decides who sees what goes there. */
export const spaceAround = (
  field: string,
  from: Reading,
  isSpace: (given: Given) => boolean = () => false
) =>
  one<Site, Fails, Needs>({
    description: `The name of the space it goes to, or "${SAME}" when that is the one it is in now.`,
    of: [],
    read: (given, at) =>
      Effect.gen(function* readSpaceAround() {
        const thing = yield* thingById(at, idAt(given, field));
        const id = known(thing?.spaceId);
        if (id === undefined) {
          return;
        }
        if (id === (yield* from(at, given))?.spaceId) {
          return SAME;
        }
        const name = known((yield* spaceById(at, id)).name);
        // A space called that would read as the one it is in.
        return name === SAME ? undefined : name;
      }),
    when: (given) => has(field)(given) && !isSpace(given),
  });
