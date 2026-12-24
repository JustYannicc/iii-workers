/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Contact groups (labels in Google Contacts): list, read, create, rename, delete, and who is in one.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { HANDS_BACK, NoWayBack, WriteFailure } from "../asks.ts";
import {
  account,
  Changed,
  ContactName,
  Failure,
  GroupName,
  NextPage,
  Total,
} from "./shared.ts";

/** One contact group, as Google Contacts shows it as a label. */
export const Group = Schema.Struct({
  etag: Schema.NullOr(Schema.String).annotate({
    description:
      "The group's version; pass it to google-contacts::groups::update to refuse a change made since.",
  }),
  member_count: Schema.NullOr(Schema.Int),
  name: Schema.NullOr(Schema.String).annotate({
    description:
      "As Google Contacts shows it; for a system group in the person's language.",
  }),
  resource_name: Schema.String,
  type: Schema.Literals(["user", "system"]).annotate({
    description:
      "user: made by the person. system: Google's own, such as myContacts and starred.",
  }),
  updated_at: Schema.NullOr(Schema.String),
});
export type Group = typeof Group.Type;

/** A group with the resource names of (some of) its members. */
export const GroupWithMembers = Schema.Struct({
  ...Group.fields,
  members: Schema.Array(Schema.String).annotate({
    description: "Resource names of members, at most members_limit of them.",
  }),
});
export type GroupWithMembers = typeof GroupWithMembers.Type;

const MembersLimit = Schema.optionalKey(
  Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 0 })).annotate({
    description: "Most member resource names to return, 100 unless given.",
  })
);

const GroupLabel = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(200)
).annotate({ description: "Unique among the person's groups." });

export const listGroups = defineFunction({
  ...reads,
  description:
    "Lists the contact groups (labels) of a Google account, the person's own and Google's system groups, with how many contacts each has.",
  error: Failure,
  id: "google-contacts::groups::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1000, minimum: 1 })
      ).annotate({ description: "Most groups to return, 100 unless given." })
    ),
    page_token: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({
    groups: Schema.Array(Group),
    next_page_token: NextPage,
    total: Total,
  }),
});

export const getGroup = defineFunction({
  ...reads,
  description:
    "Reads one contact group of a Google account and the resource names of its members.",
  error: Failure,
  id: "google-contacts::groups::get",
  input: Schema.Struct({
    account,
    members_limit: MembersLimit,
    resource_name: GroupName,
  }),
  output: GroupWithMembers,
});

export const getGroups = defineFunction({
  ...reads,
  description:
    "Reads several contact groups of one Google account at once, as google-contacts::groups::get does. Names Google does not know are listed under missing.",
  error: Failure,
  id: "google-contacts::groups::get-many",
  input: Schema.Struct({
    account,
    members_limit: MembersLimit,
    resource_names: Schema.Array(GroupName).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(200)
    ),
  }),
  output: Schema.Struct({
    groups: Schema.Array(GroupWithMembers),
    missing: Schema.Array(
      Schema.Struct({ reason: Schema.String, resource_name: Schema.String })
    ),
  }),
});

export const createGroup = defineFunction({
  ...writes,
  description: "Creates a contact group (a label) in a Google account.",
  error: WriteFailure,
  id: "google-contacts::groups::create",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, name: GroupLabel }),
  output: Group,
});

export const updateGroup = defineFunction({
  ...writes,
  description: `Renames a contact group the person made. Pass the etag from google-contacts::groups::get or list to refuse a change made since. ${HANDS_BACK}`,
  error: Schema.Union([WriteFailure, Changed]),
  id: "google-contacts::groups::update",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    etag: Schema.optionalKey(Schema.String),
    name: GroupLabel,
    resource_name: GroupName,
  }),
  output: Schema.Struct({
    ...Group.fields,
    before: Schema.Struct({ name: Schema.String }),
  }),
});

export const deleteGroup = defineFunction({
  ...writes,
  description:
    "Deletes a contact group the person made. Its contacts stay saved unless delete_contacts is true, which deletes them too.",
  error: WriteFailure,
  id: "google-contacts::groups::delete",
  input: Schema.Struct({
    account,
    delete_contacts: Schema.optionalKey(
      Schema.Boolean.annotate({
        description:
          "Also delete every contact in the group; false unless given.",
      })
    ),
    resource_name: GroupName,
  }),
  output: Schema.Struct({ deleted: GroupName }),
});

export const modifyMembers = defineFunction({
  ...writes,
  description:
    "Adds saved contacts to a contact group and removes others, up to 1000 in all. Of Google's system groups only myContacts and starred take members; taking a contact out of another one fails with NoWayBack, changing nothing, since it could not be put back.",
  error: Schema.Union([WriteFailure, NoWayBack]),
  id: "google-contacts::group-members::modify",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    add: Schema.optionalKey(Schema.Array(ContactName)),
    group: GroupName,
    remove: Schema.optionalKey(Schema.Array(ContactName)),
  }).check(
    Schema.makeFilter((input) => {
      const count = (input.add?.length ?? 0) + (input.remove?.length ?? 0);
      return count >= 1 && count <= 1000
        ? undefined
        : "Add or remove between 1 and 1000 contacts in all.";
    })
  ),
  output: Schema.Struct({
    kept: Schema.Array(Schema.String).annotate({
      description:
        "Contacts not removed because this is their last group; a contact must stay in one.",
    }),
    not_found: Schema.Array(Schema.String),
    were_in: Schema.NullOr(Schema.Array(Schema.String)).annotate({
      description:
        "Of the contacts named, those that were in the group before: to undo the change, take out the added ones that are not here and put back the removed ones that are. null when Google does not give every member and more than 100 contacts are named.",
    }),
  }),
});
