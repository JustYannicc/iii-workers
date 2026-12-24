// Whether a filter or a dashboard is the person's alone, read from Jira just before it is changed.
// It is only when Jira says so: theirs, shared with nobody to see or to change, and no mail of it
// to anybody else. Anything Jira leaves out counts as shared, and the function that asks does it.
import { Effect, Schema } from "effect";

import { AsksFirst, MadeNotPrivate } from "./contracts/own.ts";
import type { Site } from "./names/reads.ts";
import { service } from "./service.ts";
import { API } from "./site.ts";

const left = <S extends Schema.Top>(schema: S) =>
  Schema.optionalKey(Schema.NullOr(schema));
const Person = Schema.Struct({ accountId: left(Schema.String) });
const List = left(Schema.Array(Schema.Json));
const Shared = { editPermissions: List, sharePermissions: List };

const Filter = Schema.Struct({
  ...Shared,
  description: left(Schema.String),
  jql: Schema.String,
  name: Schema.String,
  owner: left(Person),
  subscriptions: left(
    Schema.Struct({
      items: left(
        Schema.Array(
          Schema.Struct({ group: left(Schema.Json), user: left(Person) })
        )
      ),
      size: left(Schema.Int),
    })
  ),
});
const Dashboard = Schema.Struct({
  ...Shared,
  description: left(Schema.String),
  name: Schema.String,
  owner: left(Person),
  systemDashboard: left(Schema.Boolean),
});
const Made = Schema.Struct({
  ...Shared,
  id: Schema.String,
  name: Schema.String,
});

type Reason = AsksFirst["reason"];

/** The person whose account this is. */
export const me = (at: Site) =>
  at.send({ method: "GET", path: `${API}/myself` }).pipe(
    service.as(Schema.Struct({ accountId: Schema.String })),
    Effect.map(({ accountId }) => accountId)
  );

/** Why others may see or change it; undefined when Jira says that nobody else does. */
const openTo = ({
  editPermissions,
  sharePermissions,
}: Pick<typeof Made.Type, keyof typeof Shared>): Reason | undefined => {
  const seen = sharePermissions ?? undefined;
  const changed = editPermissions ?? undefined;
  if (seen === undefined || changed === undefined) {
    return "cannot_tell";
  }
  return seen.length + changed.length === 0 ? undefined : "shared";
};

const ownedBy = (
  owner: typeof Filter.Type.owner,
  person: string
): Reason | undefined => {
  const whose = owner?.accountId ?? undefined;
  if (whose === undefined) {
    return "cannot_tell";
  }
  return whose === person ? undefined : "not_theirs";
};

/** How many subscriptions Jira answers at most: a list as long may have more behind it. */
const FULL_PAGE = 1000;

/** Why somebody else may be mailed what the filter finds, by those Jira says subscribe to it. */
const mailedTo = (
  subscriptions: typeof Filter.Type.subscriptions,
  person: string
): Reason | undefined => {
  const items = subscriptions?.items ?? undefined;
  if (
    items === undefined ||
    subscriptions?.size !== items.length ||
    items.length >= FULL_PAGE
  ) {
    return "cannot_tell";
  }
  return items.every(
    ({ group, user }) =>
      (group ?? undefined) === undefined && user?.accountId === person
  )
    ? undefined
    : "group_subscribed";
};

const unless = (reason: Reason | undefined, function_id: string) =>
  reason === undefined
    ? Effect.void
    : Effect.fail(new AsksFirst({ function_id, reason }));

/** The filter, once Jira said that it is the person's alone; `asks` is what does it otherwise. */
export const ownFilter = Effect.fn("jira.ownFilter")(function* ownFilter(
  at: Site,
  id: string,
  asks: string
) {
  const person = yield* me(at);
  const found = yield* at
    .send({
      method: "GET",
      params: { filter: id },
      path: `${API}/filter/{filter}`,
      query: { expand: "subscriptions" },
    })
    .pipe(service.as(Filter));
  yield* unless(
    ownedBy(found.owner, person) ??
      openTo(found) ??
      mailedTo(found.subscriptions, person),
    asks
  );
  return found;
});

/** The dashboard, once Jira said that it is the person's alone. */
export const ownDashboard = Effect.fn("jira.ownDashboard")(
  function* ownDashboard(at: Site, id: string, asks: string) {
    const person = yield* me(at);
    const found = yield* at
      .send({
        method: "GET",
        params: { dashboard: id },
        path: `${API}/dashboard/{dashboard}`,
      })
      .pipe(service.as(Dashboard));
    // Everyone sees the system dashboard, and an admin counts as its owner.
    yield* unless(
      ownedBy(found.owner, person) ??
        (found.systemDashboard === true ? "shared" : openTo(found)),
      asks
    );
    return found;
  }
);

/** Goes on only while what the person makes new is private by their own default. */
export const privateByDefault = (at: Site, asks: string) =>
  at.send({ method: "GET", path: `${API}/filter/defaultShareScope` }).pipe(
    service.as(Schema.Struct({ scope: left(Schema.String) })),
    Effect.flatMap(({ scope }) => {
      if ((scope ?? undefined) === undefined) {
        return unless("cannot_tell", asks);
      }
      return unless(
        scope === "PRIVATE" ? undefined : "shared_by_default",
        asks
      );
    })
  );

const EDITORS_UNSAID =
  "Jira did not say whether somebody else may edit it. It was sent as shared with nobody, to see or to edit; tell the person, who can look at its sharing in Jira.";

/**
 * What was made, held to being private in Jira's own answer. It exists by now, so an answer that
 * only leaves out who may edit it is no failure: it is handed back with that said.
 */
export const madePrivate = (
  what: "dashboard" | "filter",
  made: ReturnType<Site["send"]>
) =>
  made.pipe(
    service.as(Made),
    Effect.flatMap((thing) =>
      openTo({ ...thing, editPermissions: thing.editPermissions ?? [] }) ===
      undefined
        ? Effect.succeed({
            id: thing.id,
            name: thing.name,
            note:
              (thing.editPermissions ?? undefined) === undefined
                ? EDITORS_UNSAID
                : null,
          })
        : Effect.fail(new MadeNotPrivate({ id: thing.id, what }))
    )
  );
