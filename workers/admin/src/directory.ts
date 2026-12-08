// The handlers: each is one request through connect to the Directory API, decoded with the parts
// of Google's answer this worker reads and shaped into the function's output. The answers are
// described at https://developers.google.com/workspace/admin/directory/reference/rest/v1/users,
// …/groups and …/members.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import {
  getGroup,
  getUser,
  listGroups,
  listMembers,
  listUsers,
} from "./contracts.ts";
import { service } from "./service.ts";

const DIRECTORY = "/admin/directory/v1";
// The Workspace of whoever signed in, so the caller never needs its customer id.
const MY_CUSTOMER = "my_customer";
const PAGE = 100;
// Google's way of saying "never signed in".
const NEVER = "1970-01-01T00:00:00.000Z";

const GoogleUser = Schema.Struct({
  creationTime: Schema.optionalKey(Schema.String),
  id: Schema.String,
  isAdmin: Schema.optionalKey(Schema.Boolean),
  lastLoginTime: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(
    Schema.Struct({ fullName: Schema.optionalKey(Schema.String) })
  ),
  orgUnitPath: Schema.optionalKey(Schema.String),
  primaryEmail: Schema.String,
  suspended: Schema.optionalKey(Schema.Boolean),
});
const GoogleGroup = Schema.Struct({
  description: Schema.optionalKey(Schema.String),
  // An int64, which Google sends as text.
  directMembersCount: Schema.optionalKey(Schema.String),
  email: Schema.String,
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
});
const GoogleMember = Schema.Struct({
  email: Schema.optionalKey(Schema.String),
  id: Schema.String,
  role: Schema.optionalKey(Schema.String),
  status: Schema.optionalKey(Schema.String),
  type: Schema.optionalKey(Schema.String),
});
const nextPageToken = Schema.optionalKey(Schema.String);
const UserPage = Schema.Struct({
  nextPageToken,
  users: Schema.optionalKey(Schema.Array(GoogleUser)),
});
const GroupPage = Schema.Struct({
  groups: Schema.optionalKey(Schema.Array(GoogleGroup)),
  nextPageToken,
});
const MemberPage = Schema.Struct({
  members: Schema.optionalKey(Schema.Array(GoogleMember)),
  nextPageToken,
});

const user = (found: typeof GoogleUser.Type) => ({
  created_at: found.creationTime ?? null,
  email: found.primaryEmail,
  id: found.id,
  is_admin: found.isAdmin ?? false,
  last_login_at:
    found.lastLoginTime === undefined || found.lastLoginTime === NEVER
      ? null
      : found.lastLoginTime,
  name: found.name?.fullName ?? null,
  org_unit: found.orgUnitPath ?? null,
  suspended: found.suspended ?? false,
});

const group = (found: typeof GoogleGroup.Type) => {
  const count = Number(found.directMembersCount);
  return {
    description: found.description ?? null,
    direct_members: Number.isSafeInteger(count) ? count : null,
    email: found.email,
    id: found.id,
    name: found.name ?? null,
  };
};

const member = (found: typeof GoogleMember.Type) => ({
  email: found.email ?? null,
  id: found.id,
  role: found.role ?? "MEMBER",
  status: found.status ?? null,
  type: found.type ?? "USER",
});

/** How many came back, on the wide event: never who. */
const counted = Effect.fn("admin.counted")(function* counted(count: number) {
  const log = yield* EvlogLogger;
  log.set({ admin: { returned: count } });
});

export const listUsersLive = implement(listUsers, (input) =>
  Effect.gen(function* list() {
    const answer = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: `${DIRECTORY}/users`,
        query: {
          customer: MY_CUSTOMER,
          maxResults: input.limit ?? PAGE,
          orderBy: "givenName",
          pageToken: input.page_token,
          query: input.query,
        },
      })
      .pipe(service.as(UserPage));
    const users = (answer.users ?? []).map(user);
    yield* counted(users.length);
    return { next_page_token: answer.nextPageToken ?? null, users };
  })
);

export const getUserLive = implement(getUser, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      path: `${DIRECTORY}/users/${encodeURIComponent(input.user)}`,
    })
    .pipe(service.as(GoogleUser), Effect.map(user))
);

export const listGroupsLive = implement(listGroups, (input) =>
  Effect.gen(function* list() {
    const answer = yield* service
      .send({
        account: input.account,
        method: "GET",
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
      })
      .pipe(service.as(GroupPage));
    const groups = (answer.groups ?? []).map(group);
    yield* counted(groups.length);
    return { groups, next_page_token: answer.nextPageToken ?? null };
  })
);

export const getGroupLive = implement(getGroup, (input) =>
  service
    .send({
      account: input.account,
      method: "GET",
      path: `${DIRECTORY}/groups/${encodeURIComponent(input.group)}`,
    })
    .pipe(service.as(GoogleGroup), Effect.map(group))
);

export const listMembersLive = implement(listMembers, (input) =>
  Effect.gen(function* list() {
    const answer = yield* service
      .send({
        account: input.account,
        method: "GET",
        path: `${DIRECTORY}/groups/${encodeURIComponent(input.group)}/members`,
        query: {
          maxResults: input.limit ?? PAGE,
          pageToken: input.page_token,
          roles: input.roles?.join(","),
        },
      })
      .pipe(service.as(MemberPage));
    const members = (answer.members ?? []).map(member);
    yield* counted(members.length);
    return { members, next_page_token: answer.nextPageToken ?? null };
  })
);
