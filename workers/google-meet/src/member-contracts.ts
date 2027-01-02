// The members of a meeting space: who joins without knocking, and who is co-host. Reading changes
// nothing; every change gives or takes a right, so it asks the person. Google lets an app manage
// members only in spaces it made itself.
import { Schema } from "effect";
import { reads } from "google-suite";
import { lined } from "google-suite/asking";
import { defineFunction } from "iii-effect/contract";

import { ASKS, SendFailure } from "./asks.ts";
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

const MemberId = IdOf(
  "A member's id, as google-meet::members::list answers it."
);

export const listMembers = defineFunction({
  title: "List a meeting room's members",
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
  title: "Show a meeting room's member",
  ...reads,
  description: "Reads one member of a Meet space.",
  error: Failure,
  id: "google-meet::members::get",
  input: Schema.Struct({ account, member_id: MemberId, space_id: SpaceId }),
  output: Member,
});

const Address = Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u));

const AddInput = Schema.Struct({
  ...onMeeting,
  email: Address.annotate({ description: "The person's email address." }),
  role: Schema.optionalKey(Role),
});
const adding = lined({
  id: "google-meet::members::create",
  input: AddInput,
  line: createMemberLine,
});
export const createMember = defineFunction({
  title: "Add someone to a meeting room",
  ...adding.parts,
  description: `Adds a person to a Meet space this app made, by email, as co-host or as a plain member: they join without knocking. A co-host may record, mute and remove people, turn host controls off and end the call. ${ASKS}`,
  error: SendFailure,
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

const STAYS = "leave out a member whose role stays as it is";

const UpdateMemberInput = Schema.Struct({
  ...onMeeting,
  ...memberNow,
  role: Role,
});
const updating = lined({
  id: "google-meet::members::update",
  input: UpdateMemberInput,
  line: updateMemberLine,
  wrong: (member) => (isUnchanged(member) ? STAYS : undefined),
});
export const updateMember = defineFunction({
  title: "Change a member's role",
  ...updating.parts,
  description: `Changes the role of one member of a Meet space this app made. ${ASKS}`,
  error: SendFailure,
  onBehalf: "sends",
  output: Member,
});

const UpdateMembersInput = Schema.Struct({
  ...onMeeting,
  members: Schema.Array(Schema.Struct({ ...memberNow, role: Role })).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(500)
  ),
});
const updatingAll = lined({
  id: "google-meet::members::batch-update",
  input: UpdateMembersInput,
  line: updateMembersLine,
  wrong: ({ members }) => {
    if (members.some(isUnchanged)) {
      return STAYS;
    }
    return new Set(members.map(({ member_id }) => member_id)).size ===
      members.length
      ? undefined
      : "name each member once";
  },
});
export const batchUpdateMembers = defineFunction({
  title: "Change several members' roles",
  ...updatingAll.parts,
  description: `Changes the roles of several members of one Meet space this app made, all at once: as many as the person can read by name in one line. ${ASKS}`,
  error: SendFailure,
  onBehalf: "sends",
  output: Schema.Struct({ members: Schema.Array(Member) }),
});

const RemoveInput = Schema.Struct({ ...onMeeting, ...memberNow });
const removing = lined({
  id: "google-meet::members::delete",
  input: RemoveInput,
  line: deleteMemberLine,
});
export const deleteMember = defineFunction({
  title: "Remove someone from a meeting room",
  ...removing.parts,
  description: `Removes a member from a Meet space this app made, taking away the role they had in it. A co-host may still get the files of a call going on. ${ASKS}`,
  error: SendFailure,
  onBehalf: "sends",
  output: Schema.Struct({ member_id: Schema.String }),
});

/** What the person approving each reads; approval-gate calls them. They change nothing. */
export const describeCreateMember = adding.describing(createMember);
export const describeUpdateMember = updating.describing(updateMember);
export const describeBatchUpdateMembers =
  updatingAll.describing(batchUpdateMembers);
export const describeDeleteMember = removing.describing(deleteMember);
