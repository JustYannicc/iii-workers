/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Who is in a group: read, check, add, change roles and remove.
// https://developers.google.com/workspace/admin/directory/reference/rest/v1/members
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
  addMemberLine,
  removeMemberLine,
  updateMemberLine,
} from "./lines/groups.ts";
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
} from "./shared.ts";
import type { Where } from "./shared.ts";
import { describing, takesAll } from "./takes.ts";
import {
  Address,
  asRead,
  holdsNoRole,
  isSame,
  kindOf,
  onGroup,
  replaced,
  theGroup,
} from "./there.ts";
import type { OnGroup } from "./there.ts";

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
const memberAddress = Address.annotate({
  description:
    "The new member's email address: a user, a group or someone outside.",
});

const ChangeFailure = Schema.Union([SendFailure, GroupHoldsRole]);

/** A member a call acts on, as google-admin::members::list gives them. */
const onMember = {
  member: Address.annotate({
    description:
      "The member, by their email in google-admin::members::list. Everyone in the Workspace as one member has none, and is changed in the Admin console.",
  }),
  member_kind: Schema.Literals(["user", "group"]).annotate({
    description: readNow(
      "The member's type now, from google-admin::members::list: group for GROUP, user for USER. Any other type is changed in the Admin console."
    ),
  }),
  role_now: Role.annotate({
    description: readNow("The member's role in the group now."),
  }),
};

export const listMembers = defineFunction({
  title: "List a group's members",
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
  title: "Show a group member",
  ...reads,
  description: "Reads one direct member of a group: their role and status.",
  error: Failure,
  id: "google-admin::members::get",
  input: Schema.Struct({ account, group: Key, member: memberKey }),
  output: Member,
});

export const hasMember = defineFunction({
  title: "Check whether someone is in a group",
  ...reads,
  description:
    "Says whether a user is in a group, directly or through a group inside it.",
  error: Failure,
  id: "google-admin::members::has",
  input: Schema.Struct({ account, group: Key, member: memberKey }),
  output: Schema.Struct({ is_member: Schema.Boolean }),
});

export const addMember = defineFunction({
  title: "Add someone to a group",
  ...asks(
    "google-admin::members::add",
    "Adds a user or a group to a group, as member unless given: they get what is shared with it. A group that holds an admin role, or is in one that does, is refused, since its members have that role through it."
  ),
  error: ChangeFailure,
  input: Schema.Struct({
    account,
    delivery_settings: Schema.optionalKey(DeliverySettings),
    ...onGroup,
    member: memberAddress,
    member_kind: Schema.Literals(["user", "group", "outside"]).annotate({
      description: readNow(
        "user or group when google-admin::users::get or google-admin::groups::get finds the address, outside when neither does."
      ),
    }),
    role: Schema.optionalKey(Role),
  }).check(showsWhole(addMemberLine)),
  output: Member,
});
export const describeAddMember = describeContract(addMember);

export const updateMember = defineFunction({
  title: "Change someone's role in a group",
  ...asks(
    "google-admin::members::update",
    `Changes a member's role in a group, or how they receive its mail. ${HANDS_BACK} A group that holds an admin role, or is in one that does, is refused, since its members have that role through it.`
  ),
  error: ChangeFailure,
  input: Schema.Struct({
    account,
    delivery_settings: Schema.optionalKey(DeliverySettings),
    ...onGroup,
    ...onMember,
    role: Schema.optionalKey(Role),
  }).check(
    showsWhole(updateMemberLine),
    changesSomething(({ delivery_settings, role }) => ({
      delivery_settings,
      role,
    }))
  ),
  output: Schema.Struct({ ...Member.fields, before: Before }),
});
export const describeUpdateMember = describeContract(updateMember);

export const removeMember = defineFunction({
  title: "Remove someone from a group",
  ...asks(
    "google-admin::members::remove",
    "Removes a member from a group: they no longer get its mail and lose what is shared with it. A group that holds an admin role, or is in one that does, is refused, since its members have that role through it."
  ),
  error: ChangeFailure,
  input: Schema.Struct({ account, ...onGroup, ...onMember }).check(
    showsWhole(removeMemberLine)
  ),
  output: Done,
});
export const describeRemoveMember = describeContract(removeMember);

const of = (group: string): Where => ({
  params: { group },
  path: `${DIRECTORY}/groups/{group}`,
});

/** A member's settings in Google's names, without the ones left out. */
const settings = ({
  delivery_settings,
  role,
}: {
  readonly delivery_settings?: string | undefined;
  readonly role?: string | undefined;
}) => given({ delivery_settings, role });

/** What Google calls the members that have an address; any other kind is none a call can name. */
const KINDS = new Map([
  ["GROUP", "group"],
  ["USER", "user"],
]);

/** The member a call names, in a group whose members have no admin role through it. */
const theMember = Effect.fnUntraced(function* theMember(
  input: OnGroup & {
    readonly member: string;
    readonly member_kind: "group" | "user";
    readonly role_now: string;
  }
) {
  const group = yield* theGroup(input);
  const read = yield* asRead(
    "member",
    {
      account: input.account,
      ...below(of(group.found.id), "/members/{member}", {
        member: input.member,
      }),
    },
    GoogleMember,
    ({ email, role, type }) =>
      isSame(email, input.member) &&
      role === input.role_now &&
      KINDS.get(type) === input.member_kind
  );
  yield* holdsNoRole(input.account, group.found);
  return {
    at: below(of(group.found.id), "/members/{member}", {
      member: read.found.id,
    }),
    current: read.found,
    raw: read.raw,
  };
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
    Effect.gen(function* add() {
      yield* requirePersonApproval(addMember);
      yield* takesAll(addMember, input);
      const { found } = yield* theGroup(input);
      yield* heldTo(
        "member",
        (yield* kindOf(input.account, input.member)) === input.member_kind
      );
      yield* holdsNoRole(input.account, found);
      return yield* ask(
        {
          account: input.account,
          body: { ...settings(input), email: input.member },
          method: "POST",
          ...below(of(found.id), "/members"),
        },
        GoogleMember
      ).pipe(Effect.map(member));
    })
  ),
  implement(updateMember, (input) =>
    Effect.gen(function* update() {
      yield* requirePersonApproval(updateMember);
      yield* takesAll(updateMember, input);
      const { at: where, current, raw } = yield* theMember(input);
      const changes = settings(input);
      // Google changes delivery_settings only by a full update (PUT), never by patch, so what the
      // call leaves out goes along as it is.
      const updated = yield* ask(
        {
          account: input.account,
          body: { ...settings(current), ...changes },
          method: "PUT",
          ...where,
        },
        GoogleMember
      );
      return {
        ...member(updated),
        before: replaced(raw, Object.keys(changes)),
      };
    })
  ),
  implement(removeMember, (input) =>
    Effect.gen(function* remove() {
      yield* requirePersonApproval(removeMember);
      yield* takesAll(removeMember, input);
      const { at: where } = yield* theMember(input);
      return yield* act({ account: input.account, method: "DELETE", ...where });
    })
  ),
  describing(describeAddMember, addMemberLine),
  describing(describeUpdateMember, updateMemberLine),
  describing(describeRemoveMember, removeMemberLine)
);
