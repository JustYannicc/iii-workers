// Changing saved contacts: create, update and delete, one or many, and the contact's photo. Every
// one is a write. Google asks that writes for one person be sent one after another.
import { Schema } from "effect";
import { writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { ContactFields, PersonDetails } from "./person.ts";
import { account, Changed, ContactName, Failure } from "./shared.ts";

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
  error: Failure,
  id: "google-contacts::people::create",
  input: Schema.Struct({ account, ...ContactFields.fields }),
  output: PersonDetails,
});

export const createPeople = defineFunction({
  ...writes,
  description:
    "Saves up to 200 new contacts in a Google account in one request, each as google-contacts::people::create takes it.",
  error: Failure,
  id: "google-contacts::people::create-many",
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
  description:
    "Changes a saved contact. Each field given replaces that whole field (emails replaces every email address); fields left out stay as they are. Pass the etag from google-contacts::people::get to refuse a change made since.",
  error: Schema.Union([Failure, Changed]),
  id: "google-contacts::people::update",
  input: Schema.Struct({
    account,
    etag: Etag,
    resource_name: ContactName,
    ...ContactFields.fields,
  }),
  output: PersonDetails,
});

export const updatePeople = defineFunction({
  ...writes,
  description:
    "Changes up to 200 saved contacts in one request, each as google-contacts::people::update takes it. If one of them changed since its etag was read, nothing is written.",
  error: Schema.Union([Failure, Changed]),
  id: "google-contacts::people::update-many",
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
  output: Schema.Struct({ people: Schema.Array(PersonDetails) }),
});

export const deletePerson = defineFunction({
  ...writes,
  description:
    "Deletes a saved contact from a Google account. Only the saved contact goes; what Google knows of the person elsewhere, such as their profile, stays.",
  error: Failure,
  id: "google-contacts::people::delete",
  input: Schema.Struct({ account, resource_name: ContactName }),
  output: Schema.Struct({ deleted: ContactName }),
});

export const deletePeople = defineFunction({
  ...writes,
  description:
    "Deletes up to 500 saved contacts from a Google account in one request.",
  error: Failure,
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

export const updatePhoto = defineFunction({
  ...writes,
  description:
    "Sets a saved contact's photo from image bytes given as base64, such as a JPEG or PNG. Answers the contact with its new photo_url.",
  error: Failure,
  id: "google-contacts::photos::update",
  input: Schema.Struct({
    account,
    photo: Schema.String.check(
      Schema.isPattern(/^[A-Za-z0-9+/]+={0,2}$/u)
    ).annotate({ description: "The image's bytes as standard base64." }),
    resource_name: ContactName,
  }),
  output: PersonDetails,
});

export const deletePhoto = defineFunction({
  ...writes,
  description:
    "Removes the photo set for a saved contact, so Google shows its default picture.",
  error: Failure,
  id: "google-contacts::photos::delete",
  input: Schema.Struct({ account, resource_name: ContactName }),
  output: PersonDetails,
});
