// Other contacts: people a person exchanged mail with but never saved.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { WriteFailure } from "../asks.ts";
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
  title: "List people collected from mail",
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
  title: "Save someone collected from mail",
  ...writes,
  description:
    "Saves an other contact as a contact of the Google account, copying its name, email addresses and phone numbers. Answers the new saved contact.",
  error: WriteFailure,
  id: "google-contacts::other-contacts::copy",
  onBehalf: "nobody_else",
  input: Schema.Struct({ account, resource_name: OtherContactName }),
  output: PersonDetails,
});
