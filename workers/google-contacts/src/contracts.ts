/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What the worker offers: ids, typed input and output, typed failures. Every function takes
// `account`, the name of a connected Google account; without it the default account is used, and
// google-contacts::people::search asks every account.
import { Schema } from "effect";
import { Missed, reads } from "google-suite";
import { defineFunction } from "iii-effect";

import { service } from "./service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** What any Contacts function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
const { account } = service;

/** A saved contact's resource name, as Google gives it: people/c and an id. */
export const ContactName = Schema.String.check(
  Schema.isPattern(/^people\/c[A-Za-z0-9_-]+$/u)
).annotate({
  description:
    "A saved contact's resource_name, such as people/c4210896753102938472.",
});

const Labelled = Schema.Struct({
  type: Schema.NullOr(Schema.String).annotate({
    description: "How the person labelled it, such as work or mobile.",
  }),
  value: Schema.String,
});

/** One person as a list shows them: enough to tell who it is and how to reach them. */
export const Person = Schema.Struct({
  emails: Schema.Array(Labelled),
  name: Schema.NullOr(Schema.String).annotate({
    description: "The name as Google Contacts shows it.",
  }),
  organizations: Schema.Array(
    Schema.Struct({
      name: Schema.NullOr(Schema.String),
      title: Schema.NullOr(Schema.String),
    })
  ).annotate({ description: "Where they work. Empty for other contacts." }),
  phones: Schema.Array(Labelled),
  photo_url: Schema.NullOr(Schema.String).annotate({
    description:
      "A photo someone set for them; null for Google's default picture and for other contacts.",
  }),
  resource_name: Schema.String.annotate({
    description:
      "people/c… for a saved contact (read more with google-contacts::people::get), otherContacts/c… for an other contact.",
  }),
});
export type Person = typeof Person.Type;

/** A saved contact with everything google-contacts::people::get reads. */
export const PersonDetails = Schema.Struct({
  ...Person.fields,
  addresses: Schema.Array(
    Schema.Struct({
      city: Schema.NullOr(Schema.String),
      country: Schema.NullOr(Schema.String),
      formatted: Schema.NullOr(Schema.String).annotate({
        description: "The whole address as one text, as Google formats it.",
      }),
      postal_code: Schema.NullOr(Schema.String),
      region: Schema.NullOr(Schema.String),
      street: Schema.NullOr(Schema.String),
      type: Schema.NullOr(Schema.String),
    })
  ),
  biographies: Schema.Array(
    Schema.Struct({
      content_type: Schema.NullOr(
        Schema.Literals(["text_plain", "text_html"])
      ).annotate({
        description:
          "text_html when the note is HTML markup; null when Google does not say.",
      }),
      value: Schema.String,
    })
  ).annotate({ description: "The notes kept about the person." }),
  birthdays: Schema.Array(
    Schema.Struct({
      date: Schema.NullOr(Schema.String).annotate({
        description:
          "As YYYY-MM-DD, or --MM-DD when the year is not known; null when only text was given.",
      }),
      text: Schema.NullOr(Schema.String),
    })
  ),
});
export type PersonDetails = typeof PersonDetails.Type;

export const Source = Schema.Literals(["contacts", "other_contacts"]).annotate({
  description:
    "contacts: saved by the person. other_contacts: someone they exchanged mail with but never saved.",
});

export const searchPeople = defineFunction({
  ...reads,
  description:
    "Finds people by the start of a name, email address, phone number or (for saved contacts) organization, in saved contacts and other contacts, across every connected Google account unless one is named. Each person says which account and which source it came from.",
  error: Failure,
  id: "google-contacts::people::search",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 30, minimum: 1 })).annotate({
        description:
          "Most people per source and account, 10 unless given. Google answers at most 30.",
      })
    ),
    query: Schema.NonEmptyString.annotate({
      description:
        "The start of a word in a name, email address, phone number or (saved contacts only) organization, such as ada or +4179.",
    }),
  }),
  output: Schema.Struct({
    missed: Schema.Array(Missed),
    people: Schema.Array(
      Schema.Struct({
        account: Schema.String,
        source: Source,
        ...Person.fields,
      })
    ),
  }),
});

export const getPerson = defineFunction({
  ...reads,
  description:
    "Reads one saved contact of a Google account by resource_name (people/c…): names, email addresses, phone numbers, organizations, photo, postal addresses, birthdays and notes.",
  error: Failure,
  id: "google-contacts::people::get",
  input: Schema.Struct({ account, resource_name: ContactName }),
  output: PersonDetails,
});

export const Sort = Schema.Literals([
  "first_name",
  "last_name",
  "recently_changed",
  "least_recently_changed",
]).annotate({
  description: "The order of the list, least_recently_changed unless given.",
});

export const listPeople = defineFunction({
  ...reads,
  description:
    "Lists the saved contacts of a Google account, a page at a time. Pass next_page_token back as page_token with the same sort and limit.",
  error: Failure,
  id: "google-contacts::people::list",
  input: Schema.Struct({
    account,
    limit: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 1000, minimum: 1 })
      ).annotate({ description: "Most contacts to return, 100 unless given." })
    ),
    page_token: Schema.optionalKey(Schema.String),
    sort: Schema.optionalKey(Sort),
  }),
  output: Schema.Struct({
    next_page_token: Schema.NullOr(Schema.String).annotate({
      description:
        "Pass as page_token to read the next page; null on the last page.",
    }),
    people: Schema.Array(Person),
    total: Schema.NullOr(Schema.Int).annotate({
      description: "How many saved contacts the account has, when Google says.",
    }),
  }),
});
