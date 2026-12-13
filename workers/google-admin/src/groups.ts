/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Groups: read, create, change and delete them.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/groups
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  ask,
  counted,
  DIRECTORY,
  Done,
  Failure,
  Key,
  Limit,
  MY_CUSTOMER,
  NextPage,
  PAGE,
  reads,
  writes,
} from "./shared.ts";
import type { Where } from "./shared.ts";

export const Group = Schema.Struct({
  description: Schema.NullOr(Schema.String),
  direct_members: Schema.NullOr(Schema.Int),
  email: Schema.String,
  id: Schema.String,
  name: Schema.NullOr(Schema.String),
});
export type Group = typeof Group.Type;

const GoogleGroup = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  // An int64, which Google sends as text.
  directMembersCount: Schema.optionalKey(Schema.String),
  email: Schema.String,
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
});
const GroupPage = Schema.Struct({
  groups: Schema.optionalKey(Schema.Array(GoogleGroup)),
  nextPageToken: Schema.optionalKey(Schema.String),
});

const group = (found: typeof GoogleGroup.Type): Group => {
  const count = Number(found.directMembersCount);
  return {
    description: found.description ?? null,
    direct_members: Number.isSafeInteger(count) ? count : null,
    email: found.email,
    id: found.id,
    name: found.name ?? null,
  };
};

const Description = Schema.String.check(Schema.isMaxLength(4096));

export const listGroups = defineFunction({
  ...reads,
  description:
    "Lists the groups of the Workspace the account administers, or the groups one user belongs to.",
  error: Failure,
  id: "google-admin::groups::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(Limit(200)),
    page_token: Schema.optionalKey(Schema.String),
    query: Schema.optionalKey(
      Schema.String.annotate({
        description:
          "A Directory group search, such as name:Sales* (https://developers.google.com/workspace/admin/directory/v1/guides/search-groups).",
      })
    ),
    user: Schema.optionalKey(
      Key.annotate({
        description:
          "Only the groups this user belongs to. Google searches groups only across the Workspace, so this cannot be given with query.",
      })
    ),
  }).check(
    Schema.makeFilter(
      (given) =>
        given.user === undefined ||
        given.query === undefined ||
        "Give user or query, not both: Google searches groups only across the Workspace."
    )
  ),
  output: Schema.Struct({
    groups: Schema.Array(Group),
    next_page_token: NextPage,
  }),
});

export const getGroup = defineFunction({
  ...reads,
  description:
    "Reads one group of the Workspace the account administers, by id or email address.",
  error: Failure,
  id: "google-admin::groups::get",
  input: Schema.Struct({ account, group: Key }),
  output: Group,
});

export const createGroup = defineFunction({
  ...writes,
  description: "Creates a group with its own email address.",
  error: Failure,
  id: "google-admin::groups::create",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Description),
    email: Key,
    name: Schema.optionalKey(Schema.String),
  }),
  output: Group,
});

export const updateGroup = defineFunction({
  ...writes,
  description:
    "Changes a group's address, name or description. Fields left out stay as they are.",
  error: Failure,
  id: "google-admin::groups::update",
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Description),
    email: Schema.optionalKey(Key),
    group: Key,
    name: Schema.optionalKey(Schema.String),
  }),
  output: Group,
});

export const deleteGroup = defineFunction({
  ...writes,
  description: "Deletes a group. Its members stay; the group's address stops.",
  error: Failure,
  id: "google-admin::groups::delete",
  input: Schema.Struct({ account, group: Key }),
  output: Done,
});

const one = (key: string): Where => ({
  params: { key },
  path: `${DIRECTORY}/groups/{key}`,
});

export const groups = serve(
  implement(listGroups, (input) =>
    Effect.gen(function* list() {
      const answer = yield* ask(
        {
          account: input.account,
          path: `${DIRECTORY}/groups`,
          // Google takes either the Workspace or one user, not both.
          query: {
            ...(input.user === undefined
              ? { customer: MY_CUSTOMER }
              : { userKey: input.user }),
            maxResults: input.limit ?? PAGE,
            pageToken: input.page_token,
            query: input.query,
          },
        },
        GroupPage
      );
      const found = (answer.groups ?? []).map(group);
      yield* counted(found.length);
      return { groups: found, next_page_token: answer.nextPageToken ?? null };
    })
  ),
  implement(getGroup, (input) =>
    ask({ account: input.account, ...one(input.group) }, GoogleGroup).pipe(
      Effect.map(group)
    )
  ),
  implement(createGroup, ({ account: who, ...body }) =>
    ask(
      { account: who, body, method: "POST", path: `${DIRECTORY}/groups` },
      GoogleGroup
    ).pipe(Effect.map(group))
  ),
  implement(updateGroup, ({ account: who, group: key, ...body }) =>
    ask({ account: who, body, method: "PATCH", ...one(key) }, GoogleGroup).pipe(
      Effect.map(group)
    )
  ),
  implement(deleteGroup, (input) =>
    act({ account: input.account, method: "DELETE", ...one(input.group) })
  )
);
