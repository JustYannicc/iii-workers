// Who may see or change something now, and how confidential it is.
import { listAt, one, several, textAt, valueAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Predicate, Schema } from "effect";

import { orElse, partOf } from "../before.ts";
import { service } from "../service.ts";
import {
  all,
  groupName,
  idAt,
  known,
  maybe,
  oneOf,
  whoItIs,
  text,
} from "./reads.ts";
import type { Reads, Site } from "./reads.ts";
import { PLACES, read as readThing } from "./things.ts";
import type { Kind } from "./things.ts";

const groupAt = (whom: Schema.Json | undefined, type: string, id: string) =>
  textAt(whom, type)?.toLowerCase() === "group" ? [textAt(whom, id) ?? ""] : [];

/** A list as Atlassian's old restrictions take one: itself, or under `results` and nothing beside. */
export const listOrResults = (value: Schema.Json | undefined) => {
  if (Array.isArray(value)) {
    return listAt({ value }, "value");
  }
  return Predicate.isObject(value) &&
    Object.keys(value).length === 1 &&
    Array.isArray(valueAt(value, "results"))
    ? listAt(value, "results")
    : undefined;
};
/** The groups of an old restriction's body, each by its id. */
const oldGroups = (given: Given) =>
  (listOrResults(given.body) ?? []).flatMap((entry) =>
    (listOrResults(valueAt(entry, "restrictions", "group")) ?? []).flatMap(
      (group) => textAt(group, "id") ?? []
    )
  );

/** The ids of the groups a call lets in or takes off, in its order, each time it names one. */
export const groupsIn = (given: Given): readonly string[] => [
  ...listAt(given, "body", "permissions").flatMap((permission) =>
    listAt(permission, "principals").flatMap((principal) =>
      groupAt(principal, "principalType", "principalId")
    )
  ),
  ...listAt(given, "body").flatMap((assignment) =>
    groupAt(valueAt(assignment, "principal"), "principalType", "principalId")
  ),
  ...groupAt(given, "principal-type", "principal-id"),
  ...groupAt(valueAt(given, "body", "subject"), "type", "identifier"),
  ...oldGroups(given),
  ...(textAt(given, "groupId") === undefined
    ? []
    : [textAt(given, "groupId") ?? ""]),
];

export const groupNames = (of: readonly string[]): Reads =>
  several({
    count: (given) => groupsIn(given).length,
    description:
      "The name of each group the call names by id, in the order of the call; left out when it names none.",
    of,
    read: (given, at) =>
      Effect.forEach(groupsIn(given), (id) => groupName(at, id)).pipe(
        Effect.map(all)
      ),
  });

const CAN = new Map([
  ["read", "can view"],
  ["update", "can edit"],
]);

const Permissions = Schema.Struct({
  _links: maybe(Schema.Struct({ next: text })),
  results: maybe(
    Schema.Array(
      Schema.Struct({
        operation: text,
        principal: maybe(
          Schema.Struct({ principalId: text, principalType: text })
        ),
      })
    )
  ),
});
const MOST = 250;

/** What one entry of a list says, in words; undefined when Confluence leaves a part out. */
const entryNow = (
  at: Site,
  {
    operation,
    principal,
  }: {
    readonly operation?: string | null | undefined;
    readonly principal?:
      | {
          readonly principalId?: string | null | undefined;
          readonly principalType?: string | null | undefined;
        }
      | null
      | undefined;
  }
) =>
  whoItIs(at, principal?.principalType, principal?.principalId).pipe(
    Effect.map((name) => {
      const can = CAN.get(operation ?? "");
      return name === undefined || can === undefined
        ? undefined
        : `${name} ${can}`;
    })
  );

/**
 * Who stands on a thing's own list now. A call that takes entries off by a filter gets only those
 * its filter meets, which are the ones it takes off.
 */
export const listedNow = (kind: Kind): Reads =>
  several({
    description: `Who is on its own list now, of those the call replaces or takes off, each as in: Ada Example can edit; the group editors can view. From confluence::api::get-${kind}-permissions; an empty list for nobody.`,
    of: [],
    read: (given, at) =>
      at
        .send({
          method: "GET",
          params: { id: idAt(given, "id"), place: PLACES[kind] },
          path: `${at.v2}/{place}/{id}/permissions`,
          query: {
            limit: MOST,
            operation: textAt(given, "operation"),
            "principal-id": textAt(given, "principal-id"),
            "principal-type": textAt(given, "principal-type"),
          },
        })
        .pipe(
          service.as(Permissions),
          Effect.flatMap(({ _links, results }) =>
            results === undefined ||
            results === null ||
            known(_links?.next) !== undefined
              ? Effect.succeed(undefined)
              : Effect.all(results.map((entry) => entryNow(at, entry))).pipe(
                  Effect.map(all)
                )
          )
        ),
  });

const principals = (given: Given) =>
  listAt(given, "body", "permissions").flatMap((permission) =>
    listAt(permission, "principals")
  );

/** The one right in a list of somebody's; undefined when that cannot be told. */
const rightOf = (results: (typeof Permissions.Type)["results"]) => {
  const [first, ...more] = results ?? [];
  if (first === undefined) {
    return results === undefined || results === null ? undefined : "nothing";
  }
  return more.length === 0 ? CAN.get(first.operation ?? "") : undefined;
};

/** What everyone a call adds may do already, one by one: some lose the right to edit by it. */
export const hadBefore = (kind: Kind): Reads =>
  several({
    count: (given) => principals(given).length,
    description:
      "What each person or group the call names is on its list for now, in the order of the call: can view, can edit, or nothing.",
    of: [],
    read: (given, at) =>
      Effect.forEach(principals(given), (principal) =>
        at
          .send({
            method: "GET",
            params: { id: idAt(given, "id"), place: PLACES[kind] },
            path: `${at.v2}/{place}/{id}/permissions`,
            query: {
              "principal-id": textAt(principal, "principalId"),
              "principal-type": textAt(principal, "principalType"),
            },
          })
          .pipe(
            service.as(Permissions),
            Effect.map(({ results }) => rightOf(results))
          )
      ).pipe(Effect.map(all)),
  });

/** Whom a thing is open to now, as Confluence calls it. */
export const stateNow = (kind: Kind): Reads =>
  one({
    description: `Its state now: OPEN, EDIT_RESTRICTED or VIEW_RESTRICTED, from confluence::api::get-${kind}-restriction-state.`,
    of: [],
    read: (given, at) =>
      partOf(kind, "restriction-state")(at, given).pipe(
        service.as(Schema.Struct({ state: text })),
        Effect.map(({ state }) => known(state))
      ),
  });

const Level = Schema.NullOr(Schema.Struct({ name: text }));
/** What a classification level reads where none is set. */
const NO_LEVEL = "none";
const levelOf = (level: typeof Level.Type) =>
  level === null ? NO_LEVEL : known(level.name);

export const levelNow = (kind: Kind): Reads =>
  one({
    description: `Its classification level now, by name, from confluence::api::get-${kind}-classification-level; "${NO_LEVEL}" for none.`,
    of: [],
    read: (given, at) =>
      orElse(
        at
          .send({
            method: "GET",
            params: { id: idAt(given, "id"), place: PLACES[kind] },
            path: `${at.v2}/{place}/{id}/classification-level`,
            // Only pages and posts have a draft of their own to ask for.
            query:
              kind === "page" || kind === "blog-post"
                ? { status: textAt(given, "body", "status") }
                : {},
          })
          .pipe(service.as(Level), Effect.map(levelOf)),
        NO_LEVEL
      ),
  });

const spaceLevel = (at: Site, space: string) =>
  orElse(
    at
      .send({
        method: "GET",
        params: { space },
        path: `${at.v2}/spaces/{space}/classification-level/default`,
      })
      .pipe(service.as(Level), Effect.map(levelOf)),
    NO_LEVEL
  );
const ITS_DEFAULT = `The classification level the space gives what has none of its own, by name; "${NO_LEVEL}" for none.`;

/** The level of the space a call names itself. */
export const spaceLevelNow: Reads = one({
  description: ITS_DEFAULT,
  of: [],
  read: (given, at) => spaceLevel(at, idAt(given, "id")),
});

/** The level a thing falls back to: its space's. */
export const levelOfItsSpace = (kind: Kind): Reads =>
  one({
    description: ITS_DEFAULT,
    of: [],
    read: (given, at) =>
      readThing(kind)(at, given).pipe(
        Effect.flatMap((thing) => {
          const space = known(thing?.spaceId);
          return space === undefined
            ? Effect.succeed(undefined)
            : spaceLevel(at, space);
        })
      ),
  });

/** What the level a call chooses by id is called. */
export const levelChosen: Reads = oneOf(
  "The name of the classification level it gets, from confluence::api::get-classification-levels.",
  "body.id",
  (at, id) =>
    at.send({ method: "GET", path: `${at.v2}/classification-levels` }).pipe(
      service.as(Schema.Array(Schema.Struct({ id: text, name: text }))),
      Effect.map((levels) =>
        known(levels.find((level) => level.id === id)?.name)
      )
    )
);
