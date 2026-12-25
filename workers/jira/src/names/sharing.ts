// Who has something at Jira now: everyone in a role, whom a filter or a dashboard is opened to, whom
// a webhook tells.
import { listAt, one, several, shownId, textAt, textsAt } from "atlassian";
import type { Given } from "atlassian";
import { Effect, Schema } from "effect";

import { service } from "../service.ts";
import { API } from "../site.ts";
import { readProject, theDashboard } from "./places.ts";
import { Named, Whose, all, idAt, known, path, text } from "./reads.ts";
import type { Fails, Needs, Reads, Site } from "./reads.ts";

const Actor = Schema.Struct({
  actorGroup: Schema.optionalKey(Schema.NullOr(Named)),
  actorUser: Schema.optionalKey(
    Schema.NullOr(Schema.Struct({ accountId: text }))
  ),
  displayName: text,
});

/** Everyone in a role of a project now, groups by their name. */
export const inRole: Reads = several({
  description:
    "Everyone in the role now: a person as in: Ada Lovelace (id …7d4ef5), with the last six characters of the account id, or all of a short one; a group as in: the group editors; an empty list for nobody (jira::api::get-project-role, actors).",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: {
          project: idAt(given, "projectIdOrKey"),
          role: idAt(given, "id"),
        },
        path: `${API}/project/{project}/role/{role}`,
      })
      .pipe(
        service.as(
          Schema.Struct({
            actors: Schema.optionalKey(Schema.NullOr(Schema.Array(Actor))),
          })
        ),
        Effect.map(({ actors }) => {
          const found = actors ?? undefined;
          return (
            found &&
            all(
              found.map(({ actorGroup, actorUser, displayName }) => {
                const group = known(actorGroup?.name);
                const id = known(actorUser?.accountId);
                const person = known(displayName);
                if (group !== undefined) {
                  return `the group ${group}`;
                }
                return id === undefined || person === undefined
                  ? undefined
                  : `${person} (id ${shownId(id)})`;
              })
            )
          );
        })
      ),
});

const HOOK_PAGE = 100;

/** Where the webhooks a call names send to, and which events: read from the list of them all. */
export const webhooksNow: Reads = several({
  count: (given) => textsAt(given, "body", "webhookIds").length,
  description:
    "Each webhook's address, then its events, in the order of the call, as in: https://example.com/hook (jira:issue_updated, comment_created).",
  of: [],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        path: `${API}/webhook`,
        query: { maxResults: HOOK_PAGE },
      })
      .pipe(
        service.as(
          Schema.Struct({
            values: Schema.optionalKey(
              Schema.NullOr(
                Schema.Array(
                  Schema.Struct({
                    events: Schema.optionalKey(
                      Schema.NullOr(Schema.Array(Schema.String))
                    ),
                    id: Schema.optionalKey(Schema.NullOr(Schema.Int)),
                    url: text,
                  })
                )
              )
            ),
          })
        ),
        Effect.map(({ values }) =>
          all(
            textsAt(given, "body", "webhookIds").map((wanted) => {
              const hook = values?.find(({ id }) => String(id) === wanted);
              const url = known(hook?.url);
              const events = hook?.events ?? undefined;
              return url === undefined || events === undefined
                ? undefined
                : `${url} (${events.join(", ")})`;
            })
          )
        )
      ),
});

const Share = Schema.Struct({
  group: Schema.optionalKey(Schema.NullOr(Named)),
  project: Schema.optionalKey(Schema.NullOr(Named)),
  role: Schema.optionalKey(Schema.NullOr(Named)),
  type: text,
  user: Whose,
});
const EACH =
  "the group editors; the project Website; the role Admins of the project Website; a person's name; or, for everyone, the share's type (global, loggedin)";

/** Whom one share is for, in words; undefined when Jira does not say. */
const sharedNow = ({ group, project, role, type, user }: typeof Share.Type) => {
  const where = known(project?.name);
  const as = known(role?.name);
  const theGroup = known(group?.name);
  if (theGroup !== undefined) {
    return `the group ${theGroup}`;
  }
  if (where !== undefined) {
    return as === undefined
      ? `the project ${where}`
      : `the role ${as} of the project ${where}`;
  }
  return known(user?.displayName) ?? known(type);
};

/** What a share of a filter opens it to now. */
export const shareNow: Reads = one({
  description: `Whom the share is for now, as in: ${EACH}.`,
  of: ["permissionId"],
  read: (given, at) =>
    at
      .send({
        method: "GET",
        params: {
          filter: idAt(given, "id"),
          share: idAt(given, "permissionId"),
        },
        path: `${API}/filter/{filter}/permission/{share}`,
      })
      .pipe(service.as(Share), Effect.map(sharedNow)),
});

/** The names of the projects a call shares something with, in the lists at `paths`. */
export const projectNames = (paths: readonly string[]): Reads => {
  const ids = (given: Given) =>
    paths.flatMap((list) =>
      listAt(given, ...path(list)).flatMap(
        (share) => textAt(share, "project", "id") ?? []
      )
    );
  return several({
    count: (given) => ids(given).length,
    description:
      "The name of each project the call names by id, in that order; left out when it names none.",
    of: paths.map((list) => `${list}.project.id`),
    read: (given, at) =>
      Effect.forEach(ids(given), (id) =>
        readProject(at, id).pipe(
          service.as(Named),
          Effect.map(({ name }) => known(name))
        )
      ).pipe(Effect.map(all)),
  });
};

const Shares = Schema.optionalKey(Schema.NullOr(Schema.Array(Share)));

/**
 * Who may change a filter, from Jira's search: asked for by its id, Jira may leave that out. It
 * says nothing of one the search does not list, and nobody is asked to agree to that.
 */
export const listedWithEditors = (at: Site, id: string) =>
  at
    .send({
      method: "GET",
      path: `${API}/filter/search`,
      query: { expand: "editPermissions", id },
    })
    .pipe(
      service.as(
        Schema.Struct({
          values: Schema.Array(
            Schema.Struct({
              editPermissions: Schema.optionalKey(
                Schema.NullOr(Schema.Array(Schema.Json))
              ),
              id: text,
            })
          ),
        })
      ),
      Effect.map(({ values }) => ({
        editPermissions:
          values.find((each) => each.id === id)?.editPermissions ?? null,
      }))
    );

const thingAt = (at: Site, kind: "dashboard" | "filter", id: string) =>
  at.send({
    method: "GET",
    params: { thing: id },
    path:
      kind === "filter" ? `${API}/filter/{thing}` : `${API}/dashboard/{thing}`,
  });

/** Whom a filter or a dashboard is opened to now: what a call that replaces the list takes away. */
const openedTo =
  (
    kind: "dashboard" | "filter",
    field: "editPermissions" | "sharePermissions",
    from: (at: Site, id: string) => Effect.Effect<unknown, Fails, Needs> = (
      at,
      id
    ) => thingAt(at, kind, id),
    instead?: string
  ) =>
  (
    when: (given: Given) => boolean = () => true,
    idIn: (given: Given) => string = (given) => idAt(given, "id")
  ): Reads => {
    const needs = several<Site, Fails, Needs>({
      description: `Whom ${field} of jira::api::get-${kind} names now, each as in: ${EACH}; left out when the call leaves the list alone.`,
      instead,
      of: [],
      read: (given, at) =>
        from(at, idIn(given)).pipe(
          service.as(
            Schema.Struct({
              editPermissions: Shares,
              sharePermissions: Shares,
            })
          ),
          Effect.map((found) => {
            const shares = found[field] ?? undefined;
            return shares && all(shares.map(sharedNow));
          })
        ),
    });
    return { ...needs, needs: (given) => (when(given) ? undefined : 0) };
  };

export const filterSharedWith = openedTo("filter", "sharePermissions");

export const filterEditedBy = openedTo(
  "filter",
  "editPermissions",
  listedWithEditors,
  "change the filter in Jira"
);

export const dashboardSharedWith = openedTo("dashboard", "sharePermissions");

export const dashboardEditedBy = openedTo("dashboard", "editPermissions");

/** Who owns the filter or the dashboard a call names, by their name at Jira. */
const ownerOf = (
  what: "dashboard" | "filter",
  read: (at: Site, given: Given) => ReturnType<Site["send"]>,
  when: (given: Given) => boolean = () => true
): Reads =>
  one({
    description: `Who owns the ${what} now, by their name at Jira.`,
    of: [],
    read: (given, at) =>
      read(at, given).pipe(
        service.as(Schema.Struct({ owner: Whose })),
        Effect.map(({ owner }) => known(owner?.displayName))
      ),
    when,
  });

export const filterOwner = ownerOf("filter", (at, given) =>
  at.send({
    method: "GET",
    params: { filter: idAt(given, "id") },
    path: `${API}/filter/{filter}`,
  })
);

export const dashboardOwner = ownerOf(
  "dashboard",
  (at, given) =>
    at.send({
      method: "GET",
      params: { dashboard: theDashboard(given) },
      path: `${API}/dashboard/{dashboard}`,
    }),
  (given) => textAt(given, "body", "action") === "changeOwner"
);

export const shareScope: Reads = one({
  description:
    "How the person's new filters and dashboards are shared now (scope of jira::api::get-default-share-scope).",
  of: [],
  read: (_given, at) =>
    at.send({ method: "GET", path: `${API}/filter/defaultShareScope` }).pipe(
      service.as(Schema.Struct({ scope: text })),
      Effect.map(({ scope }) => known(scope))
    ),
});
