// Other contacts (people a person exchanged mail with but never saved) and the Workspace directory
// (the people and shared contacts of the person's organization).
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect";

import { Person, PersonDetails } from "./person.ts";
import {
  account,
  Failure,
  NextPage,
  OtherContactName,
  Total,
} from "./shared.ts";

const Page = {
  limit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 1000, minimum: 1 })).annotate({
      description: "Most people to return, 100 unless given.",
    })
  ),
  page_token: Schema.optionalKey(Schema.String),
};

export const listOtherContacts = defineFunction({
  ...reads,
  description:
    "Lists the other contacts of a Google account, the people Google collected from mail who were never saved, a page at a time: names, email addresses, phone numbers and photo.",
  error: Failure,
  id: "google-contacts::other-contacts::list",
  input: Schema.Struct({ account, ...Page }),
  output: Schema.Struct({
    next_page_token: NextPage,
    people: Schema.Array(Person),
    total: Total,
  }),
});

export const copyOtherContact = defineFunction({
  ...writes,
  description:
    "Saves an other contact as a contact of the Google account, copying its name, email addresses and phone numbers. Answers the new saved contact.",
  error: Failure,
  id: "google-contacts::other-contacts::copy",
  input: Schema.Struct({ account, resource_name: OtherContactName }),
  output: PersonDetails,
});

export const DirectorySource = Schema.Literals([
  "profiles",
  "shared_contacts",
]).annotate({
  description:
    "profiles: the organization's people. shared_contacts: contacts the organization shares with everyone in it. profiles unless given.",
});

export const searchDirectory = defineFunction({
  ...reads,
  description:
    "Finds people in the Workspace directory of a Google account's organization by the start of a name, email address or phone number. Works only for Workspace accounts.",
  error: Failure,
  id: "google-contacts::directory::search",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 500, minimum: 1 })).annotate(
        {
          description: "Most people to return, 20 unless given.",
        }
      )
    ),
    page_token: Schema.optionalKey(Schema.String),
    query: Schema.NonEmptyString,
    source: Schema.optionalKey(DirectorySource),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    people: Schema.Array(Person),
    total: Total,
  }),
});

export const listDirectory = defineFunction({
  ...reads,
  description:
    "Lists the Workspace directory of a Google account's organization, a page at a time. Works only for Workspace accounts.",
  error: Failure,
  id: "google-contacts::directory::list",
  input: Schema.Struct({
    account,
    ...Page,
    source: Schema.optionalKey(DirectorySource),
  }),
  output: Schema.Struct({
    next_page_token: NextPage,
    people: Schema.Array(Person),
  }),
});
