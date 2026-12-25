// What a call names of a whole space: its roles and rights, its look, its templates, how much is in
// it.
import { listAt, one, several, textAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { ofSpace, orElse } from "../before.ts";
import { isAnyone } from "../lists.ts";
import { service } from "../service.ts";
import { all, idAt, known, maybe, oneOf, text, whoItIs } from "./reads.ts";
import type { Reads, Site } from "./reads.ts";
import { spaceByKey, thingById } from "./things.ts";

const MOST = 250;
const Next = maybe(Schema.Struct({ next: text }));

const Role = Schema.Struct({ description: text, id: text, name: text });
const rolesOf = (at: Site, space: string) =>
  at
    .send({
      method: "GET",
      path: `${at.v2}/space-roles`,
      query: { limit: MOST, "space-id": space },
    })
    .pipe(
      service.as(Schema.Struct({ results: maybe(Schema.Array(Role)) })),
      Effect.map(({ results }) => results ?? [])
    );

const assignments = (given: Given) => listAt(given, "body");
const withRole = (given: Given) =>
  assignments(given).flatMap((each) => textAt(each, "roleId") ?? []);
/** The roles given to everybody of a kind at once: there the line says what they can do then. */
const withRoleForAll = (given: Given) =>
  assignments(given).flatMap((each) =>
    textAt(each, "principal", "principalType")?.toUpperCase() === "ACCESS_CLASS"
      ? (textAt(each, "roleId") ?? [])
      : []
  );

/** What each role a call gives is called, or what Confluence says one can do with it. */
const roleSays = (
  says: "description" | "name",
  ids: (given: Given) => readonly string[],
  which: string
): Reads =>
  several({
    count: (given) => ids(given).length,
    description: `The ${says} of each role the call gives${which}, in the order of the call, from confluence::api::get-available-space-roles.`,
    of: says === "name" ? ["body.roleId"] : [],
    read: (given, at) =>
      rolesOf(at, idAt(given, "id")).pipe(
        Effect.map((roles) =>
          all(
            ids(given).map((id) =>
              known(roles.find((role) => role.id === id)?.[says])
            )
          )
        )
      ),
  });

export const rolesGiven = roleSays("name", withRole, "");
export const rolesForAll = roleSays(
  "description",
  withRoleForAll,
  " to an ACCESS_CLASS"
);

/** The one role in a list of somebody's; undefined when that cannot be told. */
const roleOf = (
  results: readonly { readonly roleId?: string | null }[] | null | undefined,
  roles: readonly (typeof Role.Type)[]
) => {
  const [first, ...more] = results ?? [];
  if (first === undefined) {
    return results === undefined || results === null ? undefined : "none";
  }
  return more.length === 0
    ? known(roles.find((role) => role.id === first.roleId)?.name)
    : undefined;
};

/** Which role everyone a call names has in the space now. */
export const rolesNow: Reads = several({
  count: (given) => assignments(given).length,
  description:
    'The name of the role each of them has in the space now, in the order of the call; "none" for none.',
  of: [],
  read: (given, at) =>
    Effect.gen(function* readRolesNow() {
      const space = idAt(given, "id");
      const roles = yield* rolesOf(at, space);
      const now = yield* Effect.forEach(assignments(given), (each) =>
        at
          .send({
            method: "GET",
            params: { space },
            path: `${at.v2}/spaces/{space}/role-assignments`,
            query: {
              "principal-id": textAt(each, "principal", "principalId"),
              "principal-type": textAt(each, "principal", "principalType"),
            },
          })
          .pipe(
            service.as(
              Schema.Struct({
                results: maybe(Schema.Array(Schema.Struct({ roleId: text }))),
              })
            ),
            Effect.map(({ results }) => roleOf(results, roles))
          )
      );
      return all(now);
    }),
});

const Rights = Schema.Struct({
  _links: Next,
  results: maybe(
    Schema.Array(
      Schema.Struct({
        id: text,
        operation: maybe(Schema.Struct({ key: text, targetType: text })),
        principal: maybe(Schema.Struct({ id: text, type: text })),
      })
    )
  ),
});

/** Whose right a call takes away, and which. */
export const rightTaken: Reads = oneOf(
  "Whose right it is and which, a person with their whole account id, as in: Ada Example (id 712020:5b10): delete page; the group editors: read space. From confluence::api::get-space-permissions-assignments, which answers ids; a person's name (displayName) from confluence::api-v1::get-user, a group's from confluence::api-v1::get-group-by-group-id.",
  "id",
  (at, id, given) =>
    Effect.gen(function* readRight() {
      const space = yield* spaceByKey(at, idAt(given, "spaceKey"));
      const spaceId = known(space?.id);
      if (spaceId === undefined) {
        return;
      }
      const { results } = yield* at
        .send({
          method: "GET",
          params: { space: spaceId },
          path: `${at.v2}/spaces/{space}/permissions`,
          query: { limit: MOST },
        })
        .pipe(service.as(Rights));
      const right = results?.find((each) => each.id === id);
      const what = right?.operation;
      const { id: whose, type } = right?.principal ?? {};
      const who = yield* whoItIs(at, type, whose);
      const parts = all([who, known(what?.key), known(what?.targetType)]);
      const withId =
        type === "user" && !isAnyone(whose) ? ` (id ${whose})` : "";
      return parts === undefined
        ? undefined
        : `${parts[0]}${withId}: ${parts[1]} ${parts[2]}`;
    })
);

/** How a space looks now: the key of its theme. */
export const themeNow: Reads = one({
  description:
    'The themeKey of the space now, from confluence::api-v1::get-space-theme; "none" when it has the site\'s look.',
  of: [],
  read: (given, at) =>
    orElse(
      ofSpace("theme")(at, given).pipe(
        service.as(Schema.Struct({ themeKey: text })),
        Effect.map(({ themeKey }) => known(themeKey))
      ),
      "none"
    ),
});

/** What the home page a call gives a space is called. */
export const homePage: Reads = oneOf(
  "The title of the page that becomes the space's home.",
  "body.homepage.id",
  (at, id) =>
    thingById(at, id).pipe(Effect.map((thing) => known(thing?.title))),
  ["body.homepage.id"]
);

/** How many pages go with a space. */
export const pagesInside: Reads = one({
  description:
    'How many pages the space has, as totalSize of confluence::api-v1::search-by-cql for: space = "KEY" and type = page.',
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        path: `${at.v1}/search`,
        query: {
          cql: `space = "${idAt(given, "spaceKey").replaceAll(/[^\w~.-]/gu, "")}" and type = page`,
          limit: 1,
        },
      })
      .pipe(
        service.as(Schema.Struct({ totalSize: maybe(Schema.Int) })),
        Effect.map(({ totalSize }) => known(totalSize)?.toString())
      ),
});

const Template = Schema.Struct({
  description: text,
  labels: maybe(Schema.Array(Schema.Struct({ name: text }))),
  name: text,
  space: maybe(Schema.Struct({ key: text, name: text })),
});
const template = (
  field: string,
  says: (now: typeof Template.Type) => string | null | undefined,
  description: string,
  of: readonly string[]
) =>
  oneOf(
    description,
    field,
    (at, id) =>
      at
        .send({
          method: "GET",
          params: { id },
          path: `${at.v1}/template/{id}`,
        })
        .pipe(
          service.as(Template),
          Effect.map((now) => known(says(now)))
        ),
    of
  );

/** A template of a space. One of the whole site has no space, so its call is refused. */
export const templateNames = (field: string) => ({
  space: template(
    field,
    (now) => now.space?.name,
    "The name of the space the template is in. One of the whole site is in none, and is not changed here.",
    []
  ),
  title: template(
    field,
    (now) => now.name,
    "What the template is called now.",
    [field]
  ),
});

/** What a template is about now: a change of it puts another in its place. */
export const templateAbout: Reads = template(
  "body.templateId",
  (now) => now.description,
  'The template\'s description now; "" for none.',
  []
);
/** The labels a template loses: those it has now and the call does not. */
export const labelsLost: Reads = several({
  description:
    "The labels the template has now and the call does not give it, by name, from confluence::api-v1::get-content-template; [] for none.",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: { id: idAt(given, "body.templateId") },
        path: `${at.v1}/template/{id}`,
      })
      .pipe(
        service.as(Template),
        Effect.map(({ labels }) => {
          const names = new Set(
            listAt(given, "body", "labels").map((label) =>
              textAt(label, "name")
            )
          );
          const now = known(labels)?.map(({ name }) => known(name));
          return now === undefined
            ? undefined
            : all(now)?.filter((name) => !names.has(name));
        })
      ),
});

/** The key of the space a template is in now: another in the call would move it. */
export const templateSpace: Reads = template(
  "body.templateId",
  (now) => now.space?.key,
  "The key of the space the template is in now.",
  []
);
