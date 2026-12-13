/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Who is in a group: read, check, add, change roles and remove.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/members
import { Effect, Schema } from "effect";
import { defineFunction, implement, serve } from "iii-effect";

import {
  account,
  act,
  ask,
  below,
  counted,
  DIRECTORY,
  Done,
  Failure,
  Key,
  Limit,
  NextPage,
  PAGE,
  reads,
  writes,
} from "./shared.ts";
import type { Where } from "./shared.ts";

export const Member = Schema.Struct({
  delivery_settings: Schema.NullOr(Schema.String).annotate({
    description:
      "How they receive the group's mail: ALL_MAIL, DAILY, DIGEST, DISABLED or NONE.",
  }),
  email: Schema.NullOr(Schema.String),
  id: Schema.String,
  role: Schema.String.annotate({ description: "OWNER, MANAGER or MEMBER." }),
  status: Schema.NullOr(Schema.String).annotate({
    description: "ACTIVE, ARCHIVED, SUSPENDED or UNDEFINED.",
  }),
  type: Schema.String.annotate({
    description: "USER, GROUP, CUSTOMER or EXTERNAL.",
  }),
});
export type Member = typeof Member.Type;

const GoogleMember = Schema.Struct({
  delivery_settings: Schema.optionalKey(Schema.String),
  email: Schema.optionalKey(Schema.String),
  id: Schema.String,
  role: Schema.String,
  status: Schema.optionalKey(Schema.String),
  type: Schema.String,
});
const MemberPage = Schema.Struct({
  members: Schema.optionalKey(Schema.Array(GoogleMember)),
  nextPageToken: Schema.optionalKey(Schema.String),
});

const member = (found: typeof GoogleMember.Type): Member => ({
  delivery_settings: found.delivery_settings ?? null,
  email: found.email ?? null,
  id: found.id,
  role: found.role,
  status: found.status ?? null,
  type: found.type,
});

const Role = Schema.Literals(["OWNER", "MANAGER", "MEMBER"]);
const DeliverySettings = Schema.Literals([
  "ALL_MAIL",
  "DAILY",
  "DIGEST",
  "DISABLED",
  "NONE",
]).annotate({ description: "How the member receives the group's mail." });

const memberKey = Key.annotate({
  description: "The member: a user's or group's id or email address.",
});
// Google requires a new member's address (Member.email: "required when adding a member").
const memberAddress = Key.check(Schema.isPattern(/@/u)).annotate({
  description:
    "The new member's email address: a user, a group or someone outside.",
});

export const listMembers = defineFunction({
  ...reads,
  description:
    "Lists the members of one group: who, their role in it, and whether they are a user or a group.",
  error: Failure,
  id: "google-admin::members::list",
  input: Schema.Struct({
    account,
    group: Key,
    limit: Schema.optionalKey(Limit(200)),
    page_token: Schema.optionalKey(Schema.String),
    roles: Schema.optionalKey(
      Schema.Array(Role).annotate({
        description: "Only members with one of these roles.",
      })
    ),
  }),
  output: Schema.Struct({
    members: Schema.Array(Member),
    next_page_token: NextPage,
  }),
});

export const getMember = defineFunction({
  ...reads,
  description: "Reads one direct member of a group: their role and status.",
  error: Failure,
  id: "google-admin::members::get",
  input: Schema.Struct({ account, group: Key, member: memberKey }),
  output: Member,
});

export const hasMember = defineFunction({
  ...reads,
  description:
    "Says whether a user is in a group, directly or through a group inside it.",
  error: Failure,
  id: "google-admin::members::has",
  input: Schema.Struct({ account, group: Key, member: memberKey }),
  output: Schema.Struct({ is_member: Schema.Boolean }),
});

export const addMember = defineFunction({
  ...writes,
  description: "Adds a user or a group to a group, as member unless given.",
  error: Failure,
  id: "google-admin::members::add",
  input: Schema.Struct({
    account,
    delivery_settings: Schema.optionalKey(DeliverySettings),
    group: Key,
    member: memberAddress,
    role: Schema.optionalKey(Role),
  }),
  output: Member,
});

export const updateMember = defineFunction({
  ...writes,
  description:
    "Changes a member's role in a group, or how they receive its mail.",
  error: Failure,
  id: "google-admin::members::update",
  input: Schema.Struct({
    account,
    delivery_settings: Schema.optionalKey(DeliverySettings),
    group: Key,
    member: memberKey,
    role: Schema.optionalKey(Role),
  }).check(
    Schema.makeFilter(
      (given) =>
        given.role !== undefined ||
        given.delivery_settings !== undefined ||
        "Give role, delivery_settings or both."
    )
  ),
  output: Member,
});

export const removeMember = defineFunction({
  ...writes,
  description: "Removes a member from a group.",
  error: Failure,
  id: "google-admin::members::remove",
  input: Schema.Struct({ account, group: Key, member: memberKey }),
  output: Done,
});

const of = (group: string): Where => ({
  params: { group },
  path: `${DIRECTORY}/groups/{group}`,
});

/** A member's settings in Google's names, without the ones left out. */
const settings = (input: {
  readonly delivery_settings?: string | undefined;
  readonly role?: string | undefined;
}) => ({
  ...(input.delivery_settings === undefined
    ? {}
    : { delivery_settings: input.delivery_settings }),
  ...(input.role === undefined ? {} : { role: input.role }),
});

export const members = serve(
  implement(listMembers, (input) =>
    Effect.gen(function* list() {
      const answer = yield* ask(
        {
          account: input.account,
          ...below(of(input.group), "/members"),
          query: {
            maxResults: input.limit ?? PAGE,
            pageToken: input.page_token,
            roles: input.roles?.join(","),
          },
        },
        MemberPage
      );
      const found = (answer.members ?? []).map(member);
      yield* counted(found.length);
      return { members: found, next_page_token: answer.nextPageToken ?? null };
    })
  ),
  implement(getMember, (input) =>
    ask(
      {
        account: input.account,
        ...below(of(input.group), "/members/{member}", {
          member: input.member,
        }),
      },
      GoogleMember
    ).pipe(Effect.map(member))
  ),
  implement(hasMember, (input) =>
    ask(
      {
        account: input.account,
        ...below(of(input.group), "/hasMember/{member}", {
          member: input.member,
        }),
      },
      Schema.Struct({ isMember: Schema.Boolean })
    ).pipe(Effect.map((answer) => ({ is_member: answer.isMember })))
  ),
  implement(addMember, (input) =>
    ask(
      {
        account: input.account,
        body: { ...settings(input), email: input.member },
        method: "POST",
        ...below(of(input.group), "/members"),
      },
      GoogleMember
    ).pipe(Effect.map(member))
  ),
  // Google changes delivery_settings only by a full update (PUT), never by patch, so the member
  // is read first and its role kept unless a new one is given.
  implement(updateMember, (input) =>
    Effect.gen(function* update() {
      const at_ = below(of(input.group), "/members/{member}", {
        member: input.member,
      });
      const current = yield* ask(
        { account: input.account, ...at_ },
        GoogleMember
      );
      const changed = yield* ask(
        {
          account: input.account,
          body: {
            ...settings({
              delivery_settings:
                input.delivery_settings ?? current.delivery_settings,
              role: input.role ?? current.role,
            }),
          },
          method: "PUT",
          ...at_,
        },
        GoogleMember
      );
      return member(changed);
    })
  ),
  implement(removeMember, (input) =>
    act({
      account: input.account,
      method: "DELETE",
      ...below(of(input.group), "/members/{member}", { member: input.member }),
    })
  )
);
