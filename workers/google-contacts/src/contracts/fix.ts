// Merge & fix, as Google Contacts offers it: find contacts that look like the same person, and
// merge them into one. Google's API has no merge, so the worker does it with its own reads and
// writes.
import { Schema } from "effect";
import { reads, writes } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { WriteFailure } from "../asks.ts";
import { PersonDetails } from "./person.ts";
import { account, Changed, ContactName, Failure } from "./shared.ts";

export const findDuplicates = defineFunction({
  ...reads,
  description:
    "Finds saved contacts that look like the same person, as Google Contacts' Merge & fix suggests: the same email address, the same phone number or the same name. Reads every saved contact of the account, up to most_contacts.",
  error: Failure,
  id: "google-contacts::people::duplicates",
  input: Schema.Struct({
    account,
    most_contacts: Schema.optionalKey(
      Schema.Int.check(
        Schema.isBetween({ maximum: 25_000, minimum: 1 })
      ).annotate({
        description:
          "Most saved contacts to read, 10000 unless given; Google keeps at most 25000.",
      })
    ),
  }),
  output: Schema.Struct({
    complete: Schema.Boolean.annotate({
      description: "False when the account has more contacts than were read.",
    }),
    groups: Schema.Array(
      Schema.Struct({
        matches: Schema.Array(
          Schema.Struct({
            a: ContactName,
            b: ContactName,
            because: Schema.Array(Schema.Literals(["email", "phone", "name"])),
          })
        ).annotate({
          description:
            "Each pair that looks like one person, and what the two share. A group can join people through others, so check its pairs before merging it whole.",
        }),
        names: Schema.Array(Schema.NullOr(Schema.String)),
        resource_names: Schema.Array(ContactName),
      })
    ).annotate({
      description:
        "Contacts joined by their matches; pass the ones that are one person to google-contacts::people::merge.",
    }),
    ignored_keys: Schema.Int.annotate({
      description:
        "Email addresses, numbers and names held by more than five contacts, such as a switchboard, which join nobody.",
    }),
    read: Schema.Int,
  }),
});

export const mergePeople = defineFunction({
  ...writes,
  description:
    "Merges saved contacts of one person into the first one named, as Google Contacts' Merge does: email addresses, phone numbers, addresses, websites, labels and the other lists are combined without repeats, the first contact's name, birthday and gender win where it has them (another's fill in where it has none), notes are joined, and the other contacts are deleted. Photos are not carried over.",
  error: Schema.Union([WriteFailure, Changed]),
  id: "google-contacts::people::merge",
  input: Schema.Struct({
    account,
    resource_names: Schema.Array(ContactName)
      .check(
        Schema.isMinLength(2),
        Schema.isMaxLength(10),
        Schema.makeFilter((names) =>
          new Set(names).size === names.length
            ? undefined
            : "Name each contact once."
        )
      )
      .annotate({
        description:
          "The contacts to merge; the first is kept and the others are deleted.",
      }),
  }),
  output: Schema.Struct({
    deleted: Schema.Array(ContactName),
    merged: PersonDetails,
  }),
});
