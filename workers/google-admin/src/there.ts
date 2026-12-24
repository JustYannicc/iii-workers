// The thing a call names, read from Google after the person approved it and before anything is
// changed: it has to be what they read. A name or address is what they know it by, so every such
// call carries both, and Google's own id, once read, is what the change goes to.
import { Effect, Schema } from "effect";

import { GroupHoldsRole, heldTo, OwnAccount, readNow } from "./asks.ts";
import type { NotWhatWasApproved } from "./asks.ts";
import { service } from "./service.ts";
import { ask, CUSTOMER, DIRECTORY, Key } from "./shared.ts";
import type { Where } from "./shared.ts";

const Everything = Schema.Record(Schema.String, Schema.Json);
type Raw = typeof Everything.Type;

interface Ask extends Where {
  readonly account?: string | undefined;
  readonly query?: Readonly<Record<string, string | undefined>>;
}

/** What Google has at a path, decoded, once it is what the person read; `raw` is all of it. */
export const asRead = Effect.fnUntraced(function* asRead<A>(
  what: NotWhatWasApproved["what"],
  where: Ask,
  schema: Schema.Codec<A, unknown>,
  isIt: (found: A) => boolean
) {
  const raw = yield* ask(where, Everything);
  const found = yield* Effect.succeed(raw).pipe(service.as(schema));
  yield* heldTo(what, isIt(found));
  return { found, raw };
});

/** What the fields that change were, as Google had them. */
export const replaced = (raw: Raw, fields: readonly string[]) =>
  Object.fromEntries(fields.map((field) => [field, raw[field] ?? null]));

const holdsAll = (some: readonly string[], all: readonly string[]) =>
  all.every((each) => some.includes(each));

/**
 * Fails with NotWhatWasApproved unless `gone` is exactly what goes when `given` takes the place of
 * the list there is now: Google replaces a list, and keeps nothing a call forgot.
 * https://developers.google.com/workspace/admin/directory/v1/guides/performance
 */
export const onlyGoes = (
  what: NotWhatWasApproved["what"],
  {
    given,
    gone = [],
    now = [],
  }: {
    readonly given: readonly string[] | undefined;
    readonly gone?: readonly string[] | undefined;
    readonly now?: readonly string[] | undefined;
  }
) => {
  const goes =
    given === undefined ? [] : now.filter((each) => !given.includes(each));
  return heldTo(what, holdsAll(gone, goes) && holdsAll(goes, gone));
};

/** Addresses are the same in any case. */
export const isSame = (one: string | undefined, other: string) =>
  one?.toLowerCase() === other.toLowerCase();

/** An address, which a person can read, where an id says nothing to them. */
export const Address = Key.check(Schema.isPattern(/@/u));

const UserThere = Schema.Struct({
  id: Schema.String,
  isAdmin: Schema.optionalKey(Schema.Boolean),
  isDelegatedAdmin: Schema.optionalKey(Schema.Boolean),
  name: Schema.optionalKey(
    Schema.Struct({ fullName: Schema.optionalKey(Schema.String) })
  ),
  primaryEmail: Schema.String,
});

export const onUser = {
  name_now: Schema.NullOr(Schema.String).annotate({
    description: readNow(
      "The user's full name now: name in google-admin::users::get, null when it has none."
    ),
  }),
  user: Address.annotate({
    description:
      "The user, by their primary address: email in google-admin::users::list. Not an id or an alias.",
  }),
};
export interface OnUser {
  readonly account?: string | undefined;
  readonly name_now: string | null;
  readonly user: string;
}

/** The user a call names; `whole` also reads the Workspace's own fields. */
export const theUser = ({ account, name_now, user }: OnUser, whole = false) =>
  asRead(
    "user",
    {
      account,
      params: { user },
      path: `${DIRECTORY}/users/{user}`,
      query: { projection: whole ? "full" : undefined },
    },
    UserThere,
    (found) =>
      isSame(found.primaryEmail, user) &&
      (found.name?.fullName ?? null) === name_now
  );

export const AdminNow = Schema.Literals([
  "no",
  "admin",
  "super_admin",
]).annotate({
  description: readNow(
    "Whether the user administers the Workspace now, from google-admin::users::get: super_admin when is_admin is true, else admin when is_delegated_admin is true, else no."
  ),
});

/** Whether a user administers the Workspace; undefined when Google does not say. */
export const adminNow = ({
  isAdmin,
  isDelegatedAdmin,
}: typeof UserThere.Type): typeof AdminNow.Type | undefined => {
  if (isAdmin === undefined || isDelegatedAdmin === undefined) {
    return undefined;
  }
  if (isAdmin) {
    return "super_admin";
  }
  return isDelegatedAdmin ? "admin" : "no";
};

/** Fails with OwnAccount unless the user is surely another than the account signed in. */
export const notOwnAccount = Effect.fnUntraced(function* notOwnAccount(
  account: string | undefined,
  { id, primaryEmail }: typeof UserThere.Type
) {
  const { identity, identity_unknown } = yield* service.find(account);
  // The two are told apart by address; a connected account that has none cannot be.
  const isKnown = identity_unknown !== true && identity.name.includes("@");
  if (!isKnown || identity.id === id || isSame(identity.name, primaryEmail)) {
    return yield* new OwnAccount({ is_known: isKnown });
  }
});

const GroupThere = Schema.Struct({
  directMembersCount: Schema.optionalKey(Schema.String),
  email: Schema.String,
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
});

export const onGroup = {
  group: Address.annotate({
    description:
      "The group, by its address: email in google-admin::groups::list. Not an id or an alias.",
  }),
  group_name_now: Schema.NullOr(Schema.String).annotate({
    description: readNow(
      "The group's name now, as google-admin::groups::get gives it."
    ),
  }),
};
export interface OnGroup {
  readonly account?: string | undefined;
  readonly group: string;
  readonly group_name_now: string | null;
}

export const theGroup = ({ account, group, group_name_now }: OnGroup) =>
  asRead(
    "group",
    { account, params: { group }, path: `${DIRECTORY}/groups/{group}` },
    GroupThere,
    (found) =>
      isSame(found.email, group) && (found.name ?? null) === group_name_now
  );

/** More groups above one than anybody keeps: past them, nobody can say what they hold. */
const MOST_ABOVE = 50;

// `kind` is in every answer of Google's, so an answer without it is not read as an empty list.
const Roles = Schema.Struct({
  items: Schema.optionalKey(Schema.Array(Schema.Json)),
  kind: Schema.String,
  nextPageToken: Schema.optionalKey(Schema.String),
});
const Groups = Schema.Struct({
  groups: Schema.optionalKey(Schema.Array(GroupThere)),
  kind: Schema.String,
  nextPageToken: Schema.optionalKey(Schema.String),
});

const cannotTell = () => new GroupHoldsRole({ reason: "cannot_tell" });

/**
 * Fails with GroupHoldsRole when a group holds an admin role, or a group it is in does: Google says
 * that a role given to a group reaches the groups inside it too. Whatever Google does not say counts
 * as a role. https://knowledge.workspace.google.com/admin/users/assign-specific-admin-roles
 */
export const holdsNoRole = (
  account: string | undefined,
  { email, id }: Pick<typeof GroupThere.Type, "email" | "id">
) =>
  Effect.gen(function* look() {
    const seen = new Set<string>();
    const left = [{ email, id }];
    for (const group of left) {
      if (seen.has(group.id)) {
        continue;
      }
      if (seen.size === MOST_ABOVE) {
        return yield* cannotTell();
      }
      seen.add(group.id);
      const roles = yield* ask(
        {
          account,
          path: `${CUSTOMER}/roleassignments`,
          query: { includeIndirectRoleAssignments: true, userKey: group.id },
        },
        Roles
      );
      if ((roles.items ?? []).length > 0) {
        return yield* new GroupHoldsRole({ reason: "holds_role" });
      }
      const above = yield* ask(
        {
          account,
          path: `${DIRECTORY}/groups`,
          query: { maxResults: 200, userKey: group.email },
        },
        Groups
      );
      if (
        roles.nextPageToken !== undefined ||
        above.nextPageToken !== undefined
      ) {
        return yield* cannotTell();
      }
      left.push(...(above.groups ?? []));
    }
  }).pipe(
    Effect.catchTags({
      ServiceRefused: cannotTell,
      UnexpectedAnswer: cannotTell,
    })
  );

const ByAddress = Schema.Struct({
  email: Schema.optionalKey(Schema.String),
  primaryEmail: Schema.optionalKey(Schema.String),
});

/**
 * Whether an address is a user's or a group's of the Workspace, or neither that Google shows. An
 * alias finds them too: it is "alias", since the person reads another address than theirs.
 */
export const kindOf = Effect.fnUntraced(function* kindOf(
  account: string | undefined,
  key: string
) {
  const isA = (owner: "groups" | "users") =>
    ask(
      { account, params: { key, owner }, path: `${DIRECTORY}/{owner}/{key}` },
      ByAddress
    ).pipe(
      Effect.map((found) =>
        isSame(owner === "users" ? found.primaryEmail : found.email, key)
          ? ("own" as const)
          : ("alias" as const)
      ),
      Effect.catchIf(
        (error) =>
          error._tag === "ServiceRefused" &&
          (error.status === 403 || error.status === 404),
        () => Effect.succeed(null)
      )
    );
  const asUser = yield* isA("users");
  if (asUser !== null) {
    return asUser === "own" ? ("user" as const) : asUser;
  }
  const asGroup = yield* isA("groups");
  if (asGroup === null) {
    return "outside" as const;
  }
  return asGroup === "own" ? ("group" as const) : asGroup;
});
