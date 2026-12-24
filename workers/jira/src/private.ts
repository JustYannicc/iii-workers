// Whether a filter or a dashboard is the person's alone, read from Jira just before it is changed.
// It is only when Jira says so: theirs, shared with nobody to see or to change, and no mail of it
// to anybody else. Anything Jira leaves out counts as shared, and the function that asks does it.
// Asked for one filter by its id, Jira's documentation lists who may change it, but its example
// leaves that out and no `expand` offers it; its search offers it, for filters and for dashboards,
// so that is where this looks.
import { Effect, Option, Schema } from "effect";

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

const Listed = Schema.Struct({
  ...Shared,
  id: Schema.String,
  owner: left(Person),
});
const Page = Schema.Struct({
  isLast: left(Schema.Boolean),
  values: Schema.Array(Listed),
});

type Reason = AsksFirst["reason"];
type Lists = Pick<typeof Listed.Type, keyof typeof Shared>;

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
}: Lists): Reason | undefined => {
  const lists = [sharePermissions, editPermissions];
  if (lists.some((list) => (list ?? []).length > 0)) {
    return "shared";
  }
  return lists.every((list) => (list ?? undefined) !== undefined)
    ? undefined
    : "cannot_tell";
};

/** What Jira's search is asked to say of each thing it lists. */
const SAYING = "owner,sharePermissions,editPermissions";
/** How many of the person's dashboards are asked for at once. */
const PAGE = 100;

/** The filter `id` as Jira's search has it; undefined when it lists none. */
const listedFilter = (at: Site, id: string) =>
  at
    .send({
      method: "GET",
      path: `${API}/filter/search`,
      query: { expand: SAYING, id },
    })
    .pipe(
      service.as(Page),
      Effect.map(({ values }) => values.find((each) => each.id === id))
    );

/** The same of a dashboard, which the search does not take by id: the person's own, page by page. */
const listedDashboard = Effect.fn("jira.listedDashboard")(
  function* listedDashboard(at: Site, id: string, person: string) {
    let startAt = 0;
    for (;;) {
      const { isLast, values } = yield* at
        .send({
          method: "GET",
          path: `${API}/dashboard/search`,
          query: {
            accountId: person,
            expand: SAYING,
            maxResults: PAGE,
            startAt,
          },
        })
        .pipe(service.as(Page));
      const found = values.find((each) => each.id === id);
      if (found !== undefined || isLast === true || values.length === 0) {
        return found;
      }
      startAt += values.length;
    }
  }
);

/** Everybody either of two answers lists; null where neither has the list. */
const anybodyIn = (
  one: Lists["sharePermissions"],
  other: Lists["sharePermissions"]
) =>
  (one ?? undefined) === undefined && (other ?? undefined) === undefined
    ? null
    : [...(one ?? []), ...(other ?? [])];
/** Both lists by two answers of Jira: shared by one of them is shared, whatever the other says. */
const either = (said: Lists, listed: Lists | undefined): Lists => ({
  editPermissions: anybodyIn(said.editPermissions, listed?.editPermissions),
  sharePermissions: anybodyIn(said.sharePermissions, listed?.sharePermissions),
});

const ownedBy = (
  owner: typeof Listed.Type.owner,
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

const unless = (
  reason: Reason | undefined,
  function_id: string,
  thing?: Pick<MadeNotPrivate, "id" | "what">
) =>
  reason === undefined
    ? Effect.void
    : Effect.fail(new AsksFirst({ function_id, reason, ...thing }));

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
  const listed = yield* listedFilter(at, id);
  yield* unless(
    ownedBy(listed?.owner, person) ??
      openTo(listed ?? {}) ??
      // Its own answer may leave the lists out; one that has somebody counts all the same.
      openTo({
        editPermissions: found.editPermissions ?? [],
        sharePermissions: found.sharePermissions ?? [],
      }) ??
      mailedTo(found.subscriptions, person),
    asks,
    { id, what: "filter" }
  );
  return found;
});

/** The dashboard, once Jira said that it is the person's alone. */
export const ownDashboard = Effect.fn("jira.ownDashboard")(
  function* ownDashboard(at: Site, id: string, asks: string) {
    const thing = { id, what: "dashboard" } as const;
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
        (found.systemDashboard === true ? "shared" : undefined),
      asks,
      thing
    );
    const shared =
      openTo(found) === "cannot_tell"
        ? either(found, yield* listedDashboard(at, id, person))
        : found;
    yield* unless(openTo(shared), asks, thing);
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

const UNSAID =
  "Jira did not say whether somebody else can see or edit it. It was sent as shared with nobody; tell the person, who can look at its sharing in Jira.";

/**
 * What was made, held to being private in Jira's own answer, or where that leaves something out in
 * its search. It exists by now, so that Jira does not say is no failure: it is handed back with
 * that said.
 */
export const madePrivate = Effect.fn("jira.madePrivate")(function* madePrivate(
  at: Site,
  what: "dashboard" | "filter",
  made: ReturnType<Site["send"]>
) {
  const thing = yield* made.pipe(service.as(Made));
  const { id, name } = thing;
  const look =
    what === "filter"
      ? listedFilter(at, id)
      : me(at).pipe(
          Effect.flatMap((person) => listedDashboard(at, id, person))
        );
  const open =
    openTo(thing) === "cannot_tell"
      ? openTo(either(thing, Option.getOrUndefined(yield* Effect.option(look))))
      : openTo(thing);
  if (open === "shared") {
    return yield* new MadeNotPrivate({ id, what });
  }
  return { id, name, note: open === undefined ? null : UNSAID };
});
