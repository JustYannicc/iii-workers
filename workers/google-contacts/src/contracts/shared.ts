/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// What every Contacts contract shares: the account field and failures, the names Google gives
// people and groups, the shape of a person, and the fields a write may set.
import { Schema } from "effect";

import { service } from "../service.ts";

export { ServiceRefused, UnexpectedAnswer } from "signalbox-connect/service";

/** What any Contacts function can fail with. The first two say what a person has to do. */
export const { Failure } = service;
export const { account } = service;

/** A saved contact's resource name, as Google gives it: people/c and an id. */
export const ContactName = Schema.String.check(
  Schema.isPattern(/^people\/c[A-Za-z0-9_-]+$/u)
).annotate({
  description:
    "A saved contact's resource_name, such as people/c4210896753102938472.",
});

/** A saved contact, or a person of a Workspace directory (people/ and digits). */
export const PersonName = Schema.String.check(
  Schema.isPattern(/^people\/(?:c[A-Za-z0-9_-]+|[0-9]+)$/u)
).annotate({
  description:
    "A saved contact's resource_name (people/c…) or a directory person's (people/ and digits).",
});

/** An other contact's resource name: otherContacts/c and an id. */
export const OtherContactName = Schema.String.check(
  Schema.isPattern(/^otherContacts\/c[A-Za-z0-9_-]+$/u)
).annotate({
  description: "An other contact's resource_name, such as otherContacts/c42.",
});

/** A contact group's resource name, such as contactGroups/myContacts or contactGroups/3a1b. */
export const GroupName = Schema.String.check(
  Schema.isPattern(/^contactGroups\/[A-Za-z0-9_-]+$/u)
).annotate({
  description:
    "A contact group's resource_name, such as contactGroups/myContacts or contactGroups/starred.",
});

export const NextPage = Schema.NullOr(Schema.String).annotate({
  description:
    "Pass as page_token, with the same other inputs, to read the next page; null on the last page.",
});

export const Total = Schema.NullOr(Schema.Int).annotate({
  description: "How many there are in all, when Google says.",
});

/**
 * The contact changed after the caller read it: the etag it passed is not the contact's or the
 * group's any more. Nothing was written.
 */
export class Changed extends Schema.TaggedError<Changed>()("Changed", {
  resource_name: Schema.String,
}) {
  override get message() {
    return `${this.resource_name} changed since it was read; read it again and pass its new etag.`;
  }
}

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
      "A photo someone set for them; null for Google's default picture.",
  }),
  resource_name: Schema.String.annotate({
    description:
      "people/c… for a saved contact (read more with google-contacts::people::get), otherContacts/c… for an other contact, people/ and digits for a directory person.",
  }),
});
export type Person = typeof Person.Type;

/** A person with everything google-contacts::people::get reads. */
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
  etag: Schema.NullOr(Schema.String).annotate({
    description:
      "The saved contact's version. Pass it to google-contacts::people::update to refuse a change made since you read it; null for people who are not saved contacts.",
  }),
});
export type PersonDetails = typeof PersonDetails.Type;

const Text = Schema.optionalKey(Schema.String);
const LabelledIn = Schema.Struct({
  type: Schema.optionalKey(
    Schema.String.annotate({ description: "Such as home, work or mobile." })
  ),
  value: Schema.NonEmptyString,
});

/**
 * What a write may set on a saved contact. A field given replaces all of that field, so passing
 * emails replaces every email address; a field left out is not touched.
 */
export const ContactFields = Schema.Struct({
  addresses: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        city: Text,
        country: Text,
        postal_code: Text,
        region: Text,
        street: Text,
        type: Text,
      })
    )
  ),
  birthday: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        day: Schema.Int.check(Schema.isBetween({ maximum: 31, minimum: 1 })),
        month: Schema.Int.check(Schema.isBetween({ maximum: 12, minimum: 1 })),
        year: Schema.optionalKey(
          Schema.Int.check(Schema.isBetween({ maximum: 9999, minimum: 1 }))
        ),
      })
    ).annotate({ description: "null removes the birthday." })
  ),
  emails: Schema.optionalKey(Schema.Array(LabelledIn)),
  name: Schema.optionalKey(
    Schema.Struct({ family: Text, given: Text, middle: Text }).annotate({
      description: "Replaces the whole name.",
    })
  ),
  notes: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description: "Plain text; null removes the notes.",
    })
  ),
  organizations: Schema.optionalKey(
    Schema.Array(Schema.Struct({ department: Text, name: Text, title: Text }))
  ),
  phones: Schema.optionalKey(Schema.Array(LabelledIn)),
});
export type ContactFields = typeof ContactFields.Type;
