// Merge & fix, as Google Contacts offers it: find contacts that look like the same person, and
// merge them into one. Google's API has no merge, so the worker does it with its own reads and
// writes.
import { Schema } from "effect";
import { reads } from "google-suite";
import { defineFunction } from "iii-effect/contract";

import { Called } from "../called.ts";
import { account, ContactName, Failure } from "./shared.ts";

export const findDuplicates = defineFunction({
  title: "Find duplicate contacts",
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
        names: Schema.Array(Called).annotate({
          description:
            "What each is called, in the order of resource_names, as google-contacts::people::merge takes it: the name, or for a contact without one { known_by } with its email address or phone number, or its company where it has neither; null when it has none.",
        }),
        resource_names: Schema.Array(ContactName),
      })
    ).annotate({
      description:
        "Contacts joined by their matches; pass names and resource_names of the ones that are one person to google-contacts::people::merge, two or three at a time.",
    }),
    ignored_keys: Schema.Int.annotate({
      description:
        "Email addresses, numbers and names held by more than five contacts, such as a switchboard, which join nobody.",
    }),
    read: Schema.Int,
  }),
});
