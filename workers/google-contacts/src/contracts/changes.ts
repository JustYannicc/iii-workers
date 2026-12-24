// Changing saved contacts: create, update and delete, one or many, and the contact's photo. Every
// one is a write. Google asks that writes for one person be sent one after another.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";
import { describeContract, describeId } from "person-approval/contract";

import {
  AsksFirst,
  ASKS,
  NoWayBack,
  SendFailure,
  showsWhole,
  WriteFailure,
} from "../asks.ts";
import { replacePhotoLine } from "../lines.ts";
import { ContactFields, PersonDetails } from "./person.ts";
import { account, Changed, ContactName } from "./shared.ts";

const REPLACED =
  "Its answer hands back what Google had in the fields it replaced as before, in Google's own field names: send it again under this function's to undo it. The entry with metadata.sourcePrimary was the main one: give it main: true, since Google keeps no order. What this function has no field for, such as the dates of a job or a PO box, and the formatting of notes that were HTML (contentType TEXT_HTML), only the person can put back, in Google Contacts. An answer that is lost loses before too, so read the contact first when it matters. Taking a contact out of an old group of Google's own fails with NoWayBack.";

const Replaced = Schema.Record(
  Schema.String,
  Schema.Array(Schema.Json)
).annotate({
  description:
    "Each field that was replaced, by the name this function takes it by, with what Google had there, in Google's own words; empty for none. metadata.sourcePrimary marks the main entry.",
});

const Etag = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "The etag google-contacts::people::get gave. When given and the contact changed since, nothing is written and the call fails with Changed.",
  })
);

export const createPerson = defineFunction({
  ...writes,
  description:
    "Saves a new contact in a Google account, with any of name, email addresses, phone numbers, organizations, postal addresses, birthday and notes. Answers the contact as saved, with its resource_name.",
  error: WriteFailure,
  id: "google-contacts::people::create",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, ...ContactFields.fields }),
  output: PersonDetails,
});

export const createPeople = defineFunction({
  ...writes,
  description:
    "Saves up to 200 new contacts in a Google account in one request, each as google-contacts::people::create takes it.",
  error: WriteFailure,
  id: "google-contacts::people::create-many",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    contacts: Schema.Array(ContactFields).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(200)
    ),
  }),
  output: Schema.Struct({ people: Schema.Array(PersonDetails) }),
});

export const updatePerson = defineFunction({
  ...writes,
  description: `Changes a saved contact. Each field given replaces that whole field (emails replaces every email address); fields left out stay as they are. Pass the etag from google-contacts::people::get to refuse a change made since. ${REPLACED}`,
  error: Schema.Union([WriteFailure, Changed, NoWayBack]),
  id: "google-contacts::people::update",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    etag: Etag,
    resource_name: ContactName,
    ...ContactFields.fields,
  }),
  output: Schema.Struct({ ...PersonDetails.fields, before: Replaced }),
});

export const updatePeople = defineFunction({
  ...writes,
  description: `Changes up to 200 saved contacts in one request, each as google-contacts::people::update takes it. If one of them changed since its etag was read, nothing is written. Google answers for each: refused and unknown name those that were not, or may not have been, changed. ${REPLACED}`,
  error: Schema.Union([WriteFailure, Changed, NoWayBack]),
  id: "google-contacts::people::update-many",
  onBehalf: "nobody_else",
  input: Schema.Struct({
    account,
    contacts: Schema.Array(
      Schema.Struct({
        etag: Etag,
        resource_name: ContactName,
        ...ContactFields.fields,
      })
    ).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(200),
      Schema.makeFilter((contacts) =>
        new Set(contacts.map((each) => each.resource_name)).size ===
        contacts.length
          ? undefined
          : "Each contact may appear once; put all its changes in one entry."
      )
    ),
  }),
  output: Schema.Struct({
    before: Schema.Array(
      Schema.Struct({ fields: Replaced, resource_name: ContactName })
    ).annotate({
      description: "One for each contact that was changed or may have been.",
    }),
    people: Schema.Array(PersonDetails),
    refused: Schema.Array(
      Schema.Struct({
        code: Schema.Int.annotate({
          description:
            "Google's status code (google.rpc.Code), such as 9 when the contact changed meanwhile.",
        }),
        resource_name: ContactName,
      })
    ).annotate({
      description: "The contacts Google refused to change; they are as before.",
    }),
    unknown: Schema.Array(ContactName).annotate({
      description:
        "The contacts Google does not say of whether they were changed: read them.",
    }),
  }),
});

export const deletePerson = defineFunction({
  ...writes,
  description:
    "Deletes a saved contact from a Google account. Only the saved contact goes; what Google knows of the person elsewhere, such as their profile, stays.",
  error: WriteFailure,
  id: "google-contacts::people::delete",
  input: Schema.Struct({ account, resource_name: ContactName }),
  output: Schema.Struct({ deleted: ContactName }),
});

export const deletePeople = defineFunction({
  ...writes,
  description:
    "Deletes up to 500 saved contacts from a Google account in one request.",
  error: WriteFailure,
  id: "google-contacts::people::delete-many",
  input: Schema.Struct({
    account,
    resource_names: Schema.Array(ContactName).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(500)
    ),
  }),
  output: Schema.Struct({ deleted: Schema.Array(ContactName) }),
});

const Photo = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/u)
).annotate({ description: "The image's bytes as standard base64." });

const REPLACE = { id: "google-contacts::photos::replace" };
const ReplaceInput = Schema.Struct({
  account,
  name: Schema.NullOr(Schema.String).annotate({
    description:
      "The contact's name as google-contacts::people::get gives it; null when it has none. The person reads it when approving, and nothing changes when it is called otherwise.",
  }),
  photo: Photo,
  resource_name: ContactName,
});
export const replacePhoto = defineFunction({
  ...writes,
  ...REPLACE,
  approvalDescribe: describeId(REPLACE),
  description: `Sets a saved contact's photo where it has one already, which is then gone for good. ${ASKS}`,
  error: SendFailure,
  input: ReplaceInput.check(showsWhole(replacePhotoLine)),
  onBehalf: "sends",
  output: PersonDetails,
});
/** What the person approving it reads; approval-gate calls it. It changes nothing. */
export const describeReplacePhoto = describeContract({
  ...replacePhoto,
  input: ReplaceInput,
});

export const updatePhoto = defineFunction({
  ...writes,
  description: `Sets the photo of a saved contact that has none, from image bytes given as base64, such as a JPEG or PNG. Answers the contact with its new photo_url. One that has a photo, or of which Google does not say, fails with AsksFirst, changing nothing: ${REPLACE.id} replaces it.`,
  error: Schema.Union([WriteFailure, AsksFirst]),
  id: "google-contacts::photos::update",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, photo: Photo, resource_name: ContactName }),
  output: PersonDetails,
});

export const deletePhoto = defineFunction({
  ...writes,
  description:
    "Removes the photo set for a saved contact, so Google shows its default picture.",
  error: WriteFailure,
  id: "google-contacts::photos::delete",
  input: Schema.Struct({ account, resource_name: ContactName }),
  output: PersonDetails,
});
