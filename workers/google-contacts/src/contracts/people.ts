// Reading people: search across accounts, one person, many, and the saved contacts page by page.
import { AccountLabel } from "connect/service-contract";
import { Schema } from "effect";
import { Missed, reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { Person, PersonDetails } from "./person.ts";
import { account, Failure, NextPage, PersonName, Total } from "./shared.ts";

export const Source = Schema.Literals(["contacts", "other_contacts"]).annotate({
  description:
    "contacts: saved by the person. other_contacts: someone they exchanged mail with but never saved.",
});

export const searchPeople = defineFunction({
  title: "Search contacts",
  ...reads,
  description:
    "Finds people by the start of a name, email address, phone number or (for saved contacts) organization, in saved contacts and other contacts, across every connected Google account unless one is named. Each person says which account and which source it came from. For sources in possibly_more, try a longer name or query. Google offers no next page.",
  error: Failure,
  id: "google-contacts::people::search",
  input: Schema.Struct({
    account: Schema.optionalKey(
      AccountLabel.annotate({
        description:
          "Search only this account. Leave out to search every connected account with Contacts.",
      })
    ),
    limit: Schema.optionalKey(
      Schema.Int.check(Schema.isBetween({ maximum: 30, minimum: 1 })).annotate({
        description:
          "Most people per source and account, 10 unless given. Google answers at most 30.",
      })
    ),
    query: Schema.NonEmptyString.annotate({
      description:
        "The start of a word in a name, email address, phone number or (saved contacts only) organization, such as ada or +447700.",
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
    possibly_more: Schema.Array(
      Schema.Struct({ account: Schema.String, source: Source })
    ).annotate({
      description:
        "Each source that reached the limit in that account. More people may match. Try a longer name or query.",
    }),
    search_again: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description:
          "Accounts for which Google may have answered from an old list, as on the first search in a minute: before saying that somebody is not there, search once more in about five seconds. Somebody added since the last search can be missing all the same.",
      })
    ),
  }),
});

export const getPerson = defineFunction({
  title: "Show a contact",
  ...reads,
  description:
    "Reads one person of a Google account by resource_name, a saved contact (people/c…) or a Workspace directory person (people/ and digits): names, email addresses, phone numbers, organizations, photo, postal addresses, birthdays, notes and the contact's etag.",
  error: Failure,
  id: "google-contacts::people::get",
  input: Schema.Struct({ account, resource_name: PersonName }),
  output: PersonDetails,
});

export const getPeople = defineFunction({
  title: "Show several contacts",
  ...reads,
  description:
    "Reads several people of one Google account at once by resource_name, as google-contacts::people::get does. Names Google does not know are listed under missing.",
  error: Failure,
  id: "google-contacts::people::get-many",
  input: Schema.Struct({
    account,
    resource_names: Schema.Array(PersonName).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(200)
    ),
  }),
  output: Schema.Struct({
    missing: Schema.Array(
      Schema.Struct({ reason: Schema.String, resource_name: Schema.String })
    ).annotate({ description: "The names Google refused, and why." }),
    people: Schema.Array(PersonDetails),
  }),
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
  title: "List contacts",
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
    next_page_token: NextPage,
    people: Schema.Array(Person),
    total: Total,
  }),
});
