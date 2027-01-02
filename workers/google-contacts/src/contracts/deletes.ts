// What takes something from the person that this worker cannot give back, on their approval of exactly
// that call (`onBehalf: "deletes_for_good"`). Google Contacts keeps what is deleted there in its bin
// for 30 days (https://support.google.com/contacts/answer/7280886) and does not say so of a deletion
// through its API. Each call names what goes as Google gives it, and nothing goes when it is otherwise.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import {
  describeContract,
  describeId,
  refusedBy,
} from "person-approval/contract";
import { askedWithTotals } from "person-approval/line";

import {
  ASKS,
  MergedNotDeleted,
  NotTheirLabel,
  SendFailure,
  showsWhole,
} from "../asks.ts";
import { Called, HOW_CALLED } from "../called.ts";
import {
  deleteGroupLine,
  deletePeopleLine,
  deletePersonLine,
  deletePhotoLine,
  mergeLine,
  MOST_DELETED,
  unfit,
  unfitLabel,
  unfitMany,
} from "../lines.ts";
import { PersonDetails } from "./person.ts";
import { account, Changed, ContactName, GroupName } from "./shared.ts";

const HELD =
  "The person reads it when approving, and nothing changes when it is otherwise.";
const BIN =
  "Google Contacts keeps what a person deletes there in its bin for 30 days; Google does not say whether what this deletes goes there too.";

const name = Called.annotate({
  description: `What the contact is called: ${HOW_CALLED}. ${HELD}`,
});

/** Refuses what no line could name, with the words the person would read. */
const unless = <I>(why: (input: I) => string | undefined) =>
  Schema.makeFilter((input: I) => why(input));

const PERSON = { id: "google-contacts::people::delete" };
const PersonInput = Schema.Struct({
  account,
  name,
  resource_name: ContactName,
});
export const deletePerson = defineFunction({
  title: "Delete a contact",
  ...writes,
  ...PERSON,
  approvalDescribe: describeId(PERSON),
  description: `Deletes a saved contact from a Google account. Only the saved contact goes; what Google knows of the person elsewhere, such as their profile, stays. ${BIN} ${ASKS}`,
  error: SendFailure,
  input: PersonInput.check(showsWhole(deletePersonLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ deleted: ContactName }),
});
export const describeDeletePerson = describeContract(
  { ...deletePerson, input: PersonInput },
  refusedBy(deletePerson)
);

const PEOPLE = { id: "google-contacts::people::delete-many" };
const PeopleInput = Schema.Struct({
  account,
  contacts: Schema.Array(
    Schema.Struct({
      known_by: Schema.NullOr(Schema.NonEmptyString).annotate({
        description:
          "What tells it from another contact of that name: an email address or a phone number of it, or a company where it has neither, as google-contacts::people::get gives it; null only when it has none of these.",
      }),
      name: Schema.NullOr(Schema.NonEmptyString).annotate({
        description:
          "Its name as google-contacts::people::get gives it; null for one without a name.",
      }),
      resource_name: ContactName,
    })
  ).annotate({
    description: `The contacts to delete, each once, 1 to ${MOST_DELETED}. ${HELD}`,
  }),
});
const many = askedWithTotals(PeopleInput, deletePeopleLine, unfitMany);
export const deletePeople = defineFunction({
  title: "Delete several contacts",
  ...writes,
  ...PEOPLE,
  approvalDescribe: describeId(PEOPLE),
  description: `Deletes up to ${MOST_DELETED} saved contacts from a Google account in one request. It runs only when the person was shown the whole call, with every contact in it, for a single one too: google-contacts::people::delete deletes one contact without that. Nothing is deleted when one of them is otherwise by then. After ServiceUnavailable, UnexpectedAnswer or a ServiceRefused with a 5xx status some or all of them may be gone: read them again before another call, which asks the person anew. ${BIN} ${ASKS}`,
  error: SendFailure,
  input: many.input,
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ deleted: Schema.Array(ContactName) }),
});
export const describeDeletePeople = Object.assign(
  describeContract({ ...deletePeople, input: many.described }),
  { line: many.line }
);

const MERGE = { id: "google-contacts::people::merge" };
/** Contacts by their resource names, and in the same order what each is called. */
const MergeInput = Schema.Struct({
  account,
  names: Schema.Array(Called).annotate({
    description: `What each is called, in the order of resource_names: ${HOW_CALLED}. ${HELD}`,
  }),
  resource_names: Schema.Array(ContactName).check(Schema.isMinLength(2)),
});
export const mergePeople = defineFunction({
  title: "Merge contacts of the same person",
  ...writes,
  ...MERGE,
  approvalDescribe: describeId(MERGE),
  description: `Merges saved contacts of one person into the first one named, as Google Contacts' Merge does: email addresses, phone numbers, addresses, websites, labels and the other lists are combined without repeats, notes are joined, and the other contacts are deleted. Their photos and "File as" are lost, and so are their name, birthday and gender where the first contact has one (another's fill in where it has none). The line has room for two, or for three with short names: merge more one after another into the same first contact. names and resource_names are as a group of google-contacts::people::duplicates has them. MergedNotDeleted means the first contact is changed already and the others may still be there. ${BIN} ${ASKS}`,
  error: Schema.Union([SendFailure, Changed, MergedNotDeleted]),
  input: MergeInput.check(unless(unfit), showsWhole(mergeLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({
    deleted: Schema.Array(ContactName),
    merged: PersonDetails,
  }),
});
export const describeMergePeople = describeContract(
  { ...mergePeople, input: MergeInput },
  refusedBy(mergePeople)
);

const PHOTO = { id: "google-contacts::photos::delete" };
const PhotoInput = Schema.Struct({
  account,
  name,
  resource_name: ContactName,
});
export const deletePhoto = defineFunction({
  title: "Remove a contact's photo",
  ...writes,
  ...PHOTO,
  approvalDescribe: describeId(PHOTO),
  description: `Removes the photo set for a saved contact, so Google shows its default picture. This worker cannot bring it back; in Google Contacts a person can undo all changes to their contacts of up to 30 days, all at once, and Google does not say whether that brings a photo back. ${ASKS}`,
  error: SendFailure,
  input: PhotoInput.check(showsWhole(deletePhotoLine)),
  onBehalf: "deletes_for_good",
  output: PersonDetails,
});
export const describeDeletePhoto = describeContract(
  { ...deletePhoto, input: PhotoInput },
  refusedBy(deletePhoto)
);

const GROUP = { id: "google-contacts::groups::delete" };
const GroupInput = Schema.Struct({
  account,
  delete_contacts: Schema.optionalKey(
    Schema.Boolean.annotate({
      description:
        "Also delete every contact in the group; false unless given.",
    })
  ),
  member_count: Schema.NullOr(Schema.Int).annotate({
    description: `How many contacts are in it, as google-contacts::groups::list or ::get gives it; null, when Google does not say, only without delete_contacts. ${HELD}`,
  }),
  members: Schema.optionalKey(
    Schema.Array(ContactName).annotate({
      description: `Every contact in it, as google-contacts::groups::get gives them with members_limit 1000: needed with delete_contacts, and only then. Nothing changes when others are in it by then. For a label with more, take contacts out of it first in several calls, or the person deletes it in Google Contacts.`,
    })
  ),
  name: Schema.NullOr(Schema.String).annotate({
    description: `Its name, as google-contacts::groups::list or ::get gives it. ${HELD}`,
  }),
  resource_name: GroupName,
});
export const deleteGroup = defineFunction({
  title: "Delete a contact group",
  ...writes,
  ...GROUP,
  approvalDescribe: describeId(GROUP),
  description: `Deletes a contact group the person made, for good: nothing says afterwards who was in it. Its contacts stay saved unless delete_contacts is true, which deletes them too. A group of Google's own fails with NotTheirLabel. ${ASKS}`,
  error: Schema.Union([SendFailure, NotTheirLabel]),
  input: GroupInput.check(unless(unfitLabel), showsWhole(deleteGroupLine)),
  onBehalf: "deletes_for_good",
  output: Schema.Struct({ deleted: GroupName }),
});
export const describeDeleteGroup = describeContract(
  { ...deleteGroup, input: GroupInput },
  refusedBy(deleteGroup)
);
