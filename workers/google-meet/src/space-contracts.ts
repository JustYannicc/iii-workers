// Meeting spaces, where people meet, and their members. Reading a space or its members changes
// nothing; making a space, changing it, ending its call and changing its members do, in the
// person's name. Google lets an app end a call or manage members only in spaces it made itself.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import {
  account,
  Failure,
  IdOf,
  Limit,
  Member,
  NextPage,
  PageToken,
  Role,
  Space,
  SpaceConfigInput,
  SpaceId,
  SpaceIdOrCode,
} from "./shared.ts";

const MemberId = IdOf(
  "A member's id, as google-meet::members::list answers it."
);

export const createSpace = defineFunction({
  ...writes,
  description:
    "Makes a new Meet space with its own link, ready to join, with the settings given and the account's defaults for the rest.",
  error: Failure,
  id: "google-meet::spaces::create",
  input: Schema.Struct({
    account,
    config: Schema.optionalKey(SpaceConfigInput),
  }),
  output: Space,
});

export const getSpace = defineFunction({
  ...reads,
  description:
    "Reads a Meet space by its id or meeting code: its link, settings and the conference going on in it.",
  error: Failure,
  id: "google-meet::spaces::get",
  input: Schema.Struct({ account, space_id: SpaceIdOrCode }),
  output: Space,
});

export const updateSpace = defineFunction({
  ...writes,
  description:
    "Changes the settings of a Meet space, such as who may join without knocking or whether it records itself. Only the settings given change.",
  error: Failure,
  id: "google-meet::spaces::update",
  input: Schema.Struct({
    account,
    config: SpaceConfigInput.check(
      Schema.isMinProperties(1, {
        description: "At least one setting to change.",
      })
    ),
    space_id: SpaceId,
  }),
  output: Space,
});

export const endConference = defineFunction({
  ...writes,
  description:
    "Ends the conference going on in a Meet space, removing everyone from the call. Only for spaces this app made.",
  error: Failure,
  id: "google-meet::spaces::end-conference",
  input: Schema.Struct({ account, space_id: SpaceId }),
  output: Schema.Struct({ space_id: Schema.String }),
});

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

export const createMember = defineFunction({
  ...writes,
  description:
    "Adds a person to a Meet space this app made, by email, as co-host or as a plain member.",
  error: Failure,
  id: "google-meet::members::create",
  input: Schema.Struct({
    account,
    email: Schema.String.check(Schema.isPattern(/^[^\s@]+@[^\s@]+$/u)).annotate(
      {
        description: "The person's email address.",
      }
    ),
    role: Schema.optionalKey(Role),
    space_id: SpaceId,
  }),
  output: Member,
});

export const updateMember = defineFunction({
  ...writes,
  description: "Changes the role of one member of a Meet space this app made.",
  error: Failure,
  id: "google-meet::members::update",
  input: Schema.Struct({
    account,
    member_id: MemberId,
    role: Role,
    space_id: SpaceId,
  }),
  output: Member,
});

export const batchUpdateMembers = defineFunction({
  ...writes,
  description:
    "Changes the roles of up to 500 members of one Meet space this app made, all at once.",
  error: Failure,
  id: "google-meet::members::batch-update",
  input: Schema.Struct({
    account,
    members: Schema.Array(
      Schema.Struct({ member_id: MemberId, role: Role })
    ).check(Schema.isMinLength(1), Schema.isMaxLength(500)),
    space_id: SpaceId,
  }),
  output: Schema.Struct({ members: Schema.Array(Member) }),
});

export const deleteMember = defineFunction({
  ...writes,
  description:
    "Removes a member from a Meet space this app made, taking away the role they had in it.",
  error: Failure,
  id: "google-meet::members::delete",
  input: Schema.Struct({ account, member_id: MemberId, space_id: SpaceId }),
  output: Schema.Struct({ member_id: Schema.String }),
});
