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
  PartNotKept,
  PartsNotNamed,
  SendFailure,
  showsWhole,
  WriteFailure,
} from "../asks.ts";
import { replacePhotoLine } from "../lines.ts";
import { ContactFields, PersonDetails } from "./person.ts";
import { account, Changed, ContactName } from "./shared.ts";

const KEEPS =
  "A list given is all of that field: an entry left out goes. An entry given is laid over the one it stands for and keeps the parts it does not name; null takes a part away. A job is known by its company, an address by its street, any other entry by its value, username, person or date; of two with the same company or street, the title or the city decides. The only job or address of a contact, given alone without its company or street, is laid over the one there. Where an entry goes and another comes, the new one has to speak of every part the old one has (a corrected number of its label too), and with several entries whether it is the main one. An address given with another city is another address: give every part the old one has. With a changed country, give its country_code, and the other way round; with a changed birthday all of its parts. A whole text (formatted, unstructured, phonetic_full, a birthday's text) given back as it was while a part it says changes counts as not given. What a call leaves open fails with PartsNotNamed, which names it, and nothing is written.";

const REPLACED =
  "Its answer hands back what the fields it replaced held as before, in this function's own fields: give those again beside the resource_name to undo it, and the etag of the answer, so that a change somebody made in between is refused, not overwritten. A field that holds something this function could not write back fails with PartNotKept, and taking a contact out of an old group of Google's own with NoWayBack; both change nothing.";

const Replaced = ContactFields.annotate({
  description:
    "What each replaced field held, as this function takes it; null or an empty list for nothing.",
});

const ChangeFailure = Schema.Union([
  WriteFailure,
  Changed,
  NoWayBack,
  PartNotKept,
  PartsNotNamed,
]);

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
  description: `Changes a saved contact. Fields left out stay as they are. ${KEEPS} Pass the etag from google-contacts::people::get to refuse a change made since. ${REPLACED} An answer that is lost loses before too, so read the contact first when it matters.`,
  error: ChangeFailure,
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
  description: `Changes up to 200 saved contacts in one request, each as google-contacts::people::update takes it. The worker reads each first: when one is not as its etag says, or cannot be changed, nothing is written for any. One that changes in the instant after can be refused alone, with the others written: people are the contacts as they are now, refused and unknown those that were not, or may not have been, written. When Google refuses or does not answer the whole request, batch_failure says so, some may have been written all the same, and before is there for all. ${REPLACED}`,
  error: ChangeFailure,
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
    batch_failure: Schema.NullOr(
      Schema.Struct({
        code: Schema.NullOr(Schema.String).annotate({
          description:
            "Google's own code when it gave one: FAILED_PRECONDITION when a contact changed meanwhile, for which reading it again and asking anew helps; other for one this worker does not know.",
        }),
        failure: Schema.String.annotate({
          description: "The failure's tag, such as ServiceRefused.",
        }),
        status: Schema.NullOr(Schema.Int).annotate({
          description: "Google's HTTP status, when it answered.",
        }),
      })
    ).annotate({
      description:
        "Why Google did not answer for each contact; null when it did. Any of those in unknown may have been written: read them before trying again.",
    }),
    before: Schema.Array(
      Schema.Struct({ resource_name: ContactName, ...ContactFields.fields })
    ).annotate({
      description:
        "One for each contact that was changed or may have been: give the list again as contacts to undo it.",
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
  description: `Sets a saved contact's photo where it has one already, which this worker cannot bring back. In Google Contacts a person can undo all changes to their contacts of up to 30 days, all at once; Google does not say whether that brings a photo back. ${ASKS}`,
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
