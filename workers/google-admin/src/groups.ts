/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Groups: read, create, change and delete them.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/groups
import { given } from "connect/service";
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";
import { requirePersonApproval } from "person-approval";
import { describeContract } from "person-approval/contract";

import {
  asks,
  Before,
  changesSomething,
  GroupHoldsRole,
  HANDS_BACK,
  heldTo,
  readNow,
  SendFailure,
  showsWhole,
} from "./asks.ts";
import {
  createGroupLine,
  deleteGroupLine,
  updateGroupLine,
} from "./lines/groups.ts";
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
} from "./shared.ts";
import type { Where } from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import { Address, holdsNoRole, onGroup, replaced, theGroup } from "./there.ts";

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
  title: "List groups",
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
      ({ query, user }) =>
        user === undefined ||
        query === undefined ||
        "Give user or query, not both: Google searches groups only across the Workspace."
    )
  ),
  output: Schema.Struct({
    groups: Schema.Array(Group),
    next_page_token: NextPage,
  }),
});

export const getGroup = defineFunction({
  title: "Show a group",
  ...reads,
  description:
    "Reads one group of the Workspace the account administers, by id or email address.",
  error: Failure,
  id: "google-admin::groups::get",
  input: Schema.Struct({ account, group: Key }),
  output: Group,
});

export const createGroup = defineFunction({
  title: "Create a group",
  ...asks(
    "google-admin::groups::create",
    "Creates a group with its own email address, empty at first."
  ),
  input: Schema.Struct({
    account,
    description: Schema.optionalKey(Description),
    email: Address,
    name: Schema.optionalKey(Schema.String),
  }).check(showsWhole(createGroupLine)),
  output: Group,
});
export const describeCreateGroup = describeContract(createGroup);

export const updateGroup = defineFunction({
  title: "Change a group",
  ...asks(
    "google-admin::groups::update",
    `Changes a group's address, name or description. Fields left out stay as they are. For another address Google's API does not say whether mail to the old one still arrives; google-admin::groups::aliases::add keeps it. ${HANDS_BACK}`
  ),
  input: Schema.Struct({
    account,
    ...onGroup,
    description: Schema.optionalKey(Description),
    email: Schema.optionalKey(Address),
    name: Schema.optionalKey(Schema.String),
  }).check(
    showsWhole(updateGroupLine),
    changesSomething(({ description, email, name }) => ({
      description,
      email,
      name,
    }))
  ),
  output: Schema.Struct({ ...Group.fields, before: Before }),
});
export const describeUpdateGroup = describeContract(updateGroup);

export const deleteGroup = defineFunction({
  title: "Delete a group",
  ...asks(
    "google-admin::groups::delete",
    "Deletes a group for good. Its members stay, and lose whatever was shared with the group; mail to its address stops. A group that holds an admin role, or is in one that does, is refused."
  ),
  error: Schema.Union([SendFailure, GroupHoldsRole]),
  input: Schema.Struct({
    account,
    ...onGroup,
    direct_members_now: Schema.Int.annotate({
      description: readNow(
        "How many are in it directly: direct_members in google-admin::groups::get."
      ),
    }),
  }).check(showsWhole(deleteGroupLine)),
  output: Done,
});
export const describeDeleteGroup = describeContract(deleteGroup);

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
  implement(createGroup, (input) =>
    Effect.gen(function* create() {
      yield* requirePersonApproval(createGroup);
      yield* takesAll(createGroup, input);
      const { account: who, ...body } = input;
      return yield* ask(
        { account: who, body, method: "POST", path: `${DIRECTORY}/groups` },
        GoogleGroup
      ).pipe(Effect.map(group));
    })
  ),
  implement(updateGroup, (input) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updateGroup);
      yield* takesAll(updateGroup, input);
      const { found, raw } = yield* theGroup(input);
      const changes = given({
        description: input.description,
        email: input.email,
        name: input.name,
      });
      const updated = yield* ask(
        {
          account: input.account,
          body: changes,
          method: "PATCH",
          ...one(found.id),
        },
        GoogleGroup
      );
      return { ...group(updated), before: replaced(raw, Object.keys(changes)) };
    })
  ),
  implement(deleteGroup, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(deleteGroup);
      yield* takesAll(deleteGroup, input);
      const { found } = yield* theGroup(input);
      yield* heldTo(
        "group",
        found.directMembersCount === String(input.direct_members_now)
      );
      yield* holdsNoRole(input.account, found);
      return yield* act({
        account: input.account,
        method: "DELETE",
        ...one(found.id),
      });
    })
  ),
  describing(describeCreateGroup, createGroupLine),
  describing(describeUpdateGroup, updateGroupLine),
  describing(describeDeleteGroup, deleteGroupLine)
);
