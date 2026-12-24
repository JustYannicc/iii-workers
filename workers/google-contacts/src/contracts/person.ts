/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// The shape of a person as functions answer it, and the fields a write may set: every field of
// Google Contacts' own edit form.
import { Predicate, Schema } from "effect";

import { GroupName } from "./shared.ts";

const Maybe = Schema.NullOr(Schema.String);

const Labelled = Schema.Struct({
  type: Maybe.annotate({
    description: "How the person labelled it, such as work or mobile.",
  }),
  value: Schema.String,
});

/** One person as a list shows them: enough to tell who it is and how to reach them. */
export const Person = Schema.Struct({
  emails: Schema.Array(Labelled),
  name: Maybe.annotate({
    description: "The name as Google Contacts shows it.",
  }),
  organizations: Schema.Array(
    Schema.Struct({ department: Maybe, name: Maybe, title: Maybe })
  ).annotate({ description: "Where they work. Empty for other contacts." }),
  phones: Schema.Array(Labelled),
  photo_url: Maybe.annotate({
    description:
      "A photo someone set for them; null for Google's default picture.",
  }),
  resource_name: Schema.String.annotate({
    description:
      "people/c… for a saved contact (read more with google-contacts::people::get), otherContacts/c… for an other contact, people/ and digits for a directory person.",
  }),
});
export type Person = typeof Person.Type;

const DateText = Maybe.annotate({
  description:
    "As YYYY-MM-DD, or --MM-DD when the year is not known; null when only text was given.",
});

/** A person with everything google-contacts::people::get reads. */
export const PersonDetails = Schema.Struct({
  ...Person.fields,
  addresses: Schema.Array(
    Schema.Struct({
      city: Maybe,
      country: Maybe,
      formatted: Maybe.annotate({
        description: "The whole address as one text, as Google formats it.",
      }),
      postal_code: Maybe,
      region: Maybe,
      street: Maybe,
      type: Maybe,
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
  birthdays: Schema.Array(Schema.Struct({ date: DateText, text: Maybe })),
  chat: Schema.Array(
    Schema.Struct({ protocol: Maybe, type: Maybe, username: Schema.String })
  ).annotate({ description: "Chat (instant messaging) addresses." }),
  custom_fields: Schema.Array(
    Schema.Struct({ key: Schema.String, value: Schema.String })
  ).annotate({ description: "The person's own fields, label and value." }),
  etag: Maybe.annotate({
    description:
      "The saved contact's version. Pass it to google-contacts::people::update to refuse a change made since you read it; null for people who are not saved contacts.",
  }),
  events: Schema.Array(Schema.Struct({ date: DateText, type: Maybe })).annotate(
    { description: "Significant dates, such as an anniversary." }
  ),
  internet_calls: Schema.Array(Labelled).annotate({
    description: "SIP addresses for internet calls.",
  }),
  labels: Schema.Array(Schema.String).annotate({
    description:
      "The contact groups (labels) the contact is in, as resource names, such as contactGroups/myContacts.",
  }),
  name_parts: Schema.NullOr(
    Schema.Struct({
      family: Maybe,
      given: Maybe,
      middle: Maybe,
      phonetic_family: Maybe,
      phonetic_given: Maybe,
      phonetic_middle: Maybe,
      prefix: Maybe,
      suffix: Maybe,
    })
  ),
  nicknames: Schema.Array(Schema.String),
  relations: Schema.Array(
    Schema.Struct({ person: Schema.String, type: Maybe })
  ).annotate({ description: "Related people, such as a spouse or a manager." }),
  websites: Schema.Array(Labelled),
});
export type PersonDetails = typeof PersonDetails.Type;

const Text = Schema.optionalKey(Schema.String);

type MayBeMain = string | { readonly main?: boolean };

/** Whether an entry of a write says that it is the main one of its field. */
export const isMain = (entry: MayBeMain) =>
  !Predicate.isString(entry) && entry.main === true;

const main = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "true for the contact's main one of these, at most one; without it Google chooses.",
  })
);

/** A list of which one entry may be the main one. */
const oneMain = <S extends Schema.Top & { readonly Type: MayBeMain }>(
  entry: S
) =>
  Schema.Array(entry).check(
    Schema.makeFilter((entries) =>
      entries.filter((each) => isMain(each)).length > 1
        ? "Only one entry of a field can be the main one."
        : undefined
    )
  );

const LabelledIn = Schema.Struct({
  main,
  type: Schema.optionalKey(
    Schema.String.annotate({ description: "Such as home, work or mobile." })
  ),
  value: Schema.NonEmptyString,
});
const Day = Schema.Struct({
  day: Schema.Int.check(Schema.isBetween({ maximum: 31, minimum: 1 })),
  month: Schema.Int.check(Schema.isBetween({ maximum: 12, minimum: 1 })),
  year: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 9999, minimum: 1 }))
  ),
});

/**
 * What a write may set on a saved contact: every field of Google Contacts' edit form. A field
 * given replaces all of that field, so passing emails replaces every email address; a field left
 * out is not touched.
 */
export const ContactFields = Schema.Struct({
  addresses: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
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
    Schema.NullOr(Day).annotate({ description: "null removes the birthday." })
  ),
  chat: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
        protocol: Schema.optionalKey(
          Schema.String.annotate({ description: "Such as skype or jabber." })
        ),
        type: Text,
        username: Schema.NonEmptyString,
      })
    )
  ),
  custom_fields: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
        key: Schema.NonEmptyString,
        value: Schema.String,
      })
    )
  ),
  emails: Schema.optionalKey(oneMain(LabelledIn)),
  events: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
        date: Day,
        type: Schema.optionalKey(
          Schema.String.annotate({ description: "Such as anniversary." })
        ),
      })
    )
  ),
  internet_calls: Schema.optionalKey(oneMain(LabelledIn)),
  labels: Schema.optionalKey(
    Schema.Array(GroupName).check(Schema.isMinLength(1)).annotate({
      description:
        "Replaces the contact's groups. Include contactGroups/myContacts to keep it among the contacts; Google refuses an empty list. Leaving out an old group of Google's own that the contact is in, such as contactGroups/friends, fails with NoWayBack.",
    })
  ),
  name: Schema.optionalKey(
    Schema.Struct({
      family: Text,
      given: Text,
      middle: Text,
      phonetic_family: Text,
      phonetic_given: Text,
      phonetic_middle: Text,
      prefix: Text,
      suffix: Text,
    }).annotate({ description: "Replaces the whole name." })
  ),
  nicknames: Schema.optionalKey(
    oneMain(
      Schema.Union([
        Schema.NonEmptyString,
        Schema.Struct({ main, value: Schema.NonEmptyString }),
      ])
    )
  ),
  notes: Schema.optionalKey(
    Schema.NullOr(Schema.String).annotate({
      description: "Plain text; null removes the notes.",
    })
  ),
  organizations: Schema.optionalKey(
    oneMain(Schema.Struct({ department: Text, main, name: Text, title: Text }))
  ),
  phones: Schema.optionalKey(oneMain(LabelledIn)),
  relations: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
        person: Schema.NonEmptyString.annotate({
          description: "The related person's name.",
        }),
        type: Schema.optionalKey(
          Schema.String.annotate({ description: "Such as spouse or manager." })
        ),
      })
    )
  ),
  websites: Schema.optionalKey(oneMain(LabelledIn)),
});
export type ContactFields = typeof ContactFields.Type;
