// The members of a meeting space: who joins without knocking, and who is co-host. Reading changes
// nothing; every change gives or takes a right, so it asks the person. Google lets an app manage
// members only in spaces it made itself.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import { ASKS, SendFailure, showsWhole } from "./asks.ts";
import {
  account,
  Failure,
  IdOf,
  Limit,
  Member,
  NextPage,
  PageToken,
  Role,
  RoleNow,
  SpaceId,
} from "./shared.ts";
import { onMeeting, READ } from "./space-contracts.ts";
import {
  createMemberLine,
  deleteMemberLine,
  isUnchanged,
  updateMemberLine,
  updateMembersLine,
} from "./space-lines.ts";
import type { MemberChange } from "./space-lines.ts";

const MemberId = IdOf(
  "A member's id, as google-meet::members::list answers it."
);

export const listMembers = defineFunction({
  ...reads,
  description:
    "Lists the members of a Meet space this app made: people given a role in it, such as co-host.",
  error: Failure,
  id: "google-meet::members::list",
  input: Schema.Struct({
    account,
    limit: Limit(500),
    page_token: PageToken,
    space_id: SpaceId,
  }),
  output: Schema.Struct({
    members: Schema.Array(Member),
    next_page_token: NextPage,
  }),
});

export const getMember = defineFunction({
  ...reads,
  description: "Reads one member of a Meet space.",
  error: Failure,
  id: "google-meet::members::get",
  input: Schema.Struct({ account, member_id: MemberId, space_id: SpaceId }),
  output: Member,
});

const Address = Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u));

const ADD = { id: "google-meet::members::create" };
const AddInput = Schema.Struct({
  ...onMeeting,
  email: Address.annotate({ description: "The person's email address." }),
  role: Schema.optionalKey(Role),
});
export const createMember = defineFunction({
  ...writes,
  ...ADD,
  approvalDescribe: describeId(ADD),
  description: `Adds a person to a Meet space this app made, by email, as co-host or as a plain member: they join without knocking. A co-host may record, mute and remove people, turn host controls off and end the call. ${ASKS}`,
  error: SendFailure,
  input: AddInput.check(showsWhole(createMemberLine)),
  onBehalf: "sends",
  output: Member,
});

/** A member by their id, and what the person knows them by. */
const memberNow = {
  email_now: Address.annotate({
    description: `The member's address, from google-meet::members::list. ${READ}`,
  }),
  member_id: MemberId,
  role_now: RoleNow.annotate({
    description:
      "The member's role now, as google-meet::members::list answers it: null when Google names none. The person reads it when approving, and nothing changes when it is otherwise.",
  }),
};

const changesRole = Schema.makeFilter((member: MemberChange) =>
  isUnchanged(member) ? "leave out a member whose role stays as it is" : true
);

const UPDATE_MEMBER = { id: "google-meet::members::update" };
const UpdateMemberInput = Schema.Struct({
  ...onMeeting,
  ...memberNow,
  role: Role,
});
export const updateMember = defineFunction({
  ...writes,
  ...UPDATE_MEMBER,
  approvalDescribe: describeId(UPDATE_MEMBER),
  description: `Changes the role of one member of a Meet space this app made. ${ASKS}`,
  error: SendFailure,
  input: UpdateMemberInput.check(showsWhole(updateMemberLine), changesRole),
  onBehalf: "sends",
  output: Member,
});

const UPDATE_MEMBERS = { id: "google-meet::members::batch-update" };
const UpdateMembersInput = Schema.Struct({
  ...onMeeting,
  members: Schema.Array(Schema.Struct({ ...memberNow, role: Role })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(500)
  ),
});
export const batchUpdateMembers = defineFunction({
  ...writes,
  ...UPDATE_MEMBERS,
  approvalDescribe: describeId(UPDATE_MEMBERS),
  description: `Changes the roles of several members of one Meet space this app made, all at once: as many as the person can read by name in one line. ${ASKS}`,
  error: SendFailure,
  input: UpdateMembersInput.check(
    showsWhole(updateMembersLine),
    Schema.makeFilter(({ members }) =>
      members.some(isUnchanged)
        ? "leave out a member whose role stays as it is"
        : true
    ),
    Schema.makeFilter(({ members }) =>
      new Set(members.map(({ member_id }) => member_id)).size === members.length
        ? true
        : "name each member once"
    )
  ),
  onBehalf: "sends",
  output: Schema.Struct({ members: Schema.Array(Member) }),
});

const REMOVE = { id: "google-meet::members::delete" };
const RemoveInput = Schema.Struct({ ...onMeeting, ...memberNow });
export const deleteMember = defineFunction({
  ...writes,
  ...REMOVE,
  approvalDescribe: describeId(REMOVE),
  description: `Removes a member from a Meet space this app made, taking away the role they had in it. A co-host may still get the files of a call going on. ${ASKS}`,
  error: SendFailure,
  input: RemoveInput.check(showsWhole(deleteMemberLine)),
  onBehalf: "sends",
  output: Schema.Struct({ member_id: Schema.String }),
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateMember = describeContract({
  ...createMember,
  input: AddInput,
});
export const describeUpdateMember = describeContract({
  ...updateMember,
  input: UpdateMemberInput,
});
export const describeBatchUpdateMembers = describeContract({
  ...batchUpdateMembers,
  input: UpdateMembersInput,
});
export const describeDeleteMember = describeContract({
  ...deleteMember,
  input: RemoveInput,
});
