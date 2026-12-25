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
    "As YYYY-MM-DD, --MM-DD when the year is not known, or YYYY-MM or YYYY; null when only text was given. A change takes it as { year, month, day }.",
});

/** A part only few contacts have: left out where there is none. */
const Some = Schema.optionalKey(Schema.String);
const SomeDate = Schema.optionalKey(
  Schema.String.annotate({
    description:
      "As YYYY-MM-DD, YYYY-MM or YYYY; a change takes it as { year, month, day }.",
  })
);

const Main = Schema.optionalKey(
  Schema.Literal(true).annotate({
    description: "The contact's main one of these; left out for the others.",
  })
);
const FromProfile = Schema.optionalKey(
  Schema.Literal(true).annotate({
    description:
      "It is not the contact's own but from a Google profile linked to it: a change neither takes nor touches it. Left out for the contact's own.",
  })
);
const marks = { from_profile: FromProfile, main: Main };
const Marked = Schema.Struct({ ...Labelled.fields, ...marks });

/** A person with everything google-contacts::people::get reads. */
export const PersonDetails = Schema.Struct({
  ...Person.fields,
  addresses: Schema.Array(
    Schema.Struct({
      ...marks,
      city: Maybe,
      country: Maybe,
      country_code: Some,
      extended: Some.annotate({ description: "The second line." }),
      formatted: Maybe.annotate({
        description: "The whole address as one text, as Google formats it.",
      }),
      po_box: Some,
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
      from_profile: FromProfile,
      value: Schema.String,
    })
  ).annotate({ description: "The notes kept about the person." }),
  birthdays: Schema.Array(
    Schema.Struct({ date: DateText, from_profile: FromProfile, text: Maybe })
  ),
  chat: Schema.Array(
    Schema.Struct({
      ...marks,
      protocol: Maybe,
      type: Maybe,
      username: Schema.String,
    })
  ).annotate({ description: "Chat (instant messaging) addresses." }),
  custom_fields: Schema.Array(
    Schema.Struct({ key: Schema.String, ...marks, value: Schema.String })
  ).annotate({ description: "The person's own fields, label and value." }),
  etag: Maybe.annotate({
    description:
      "The saved contact's version. Pass it to google-contacts::people::update to refuse a change made since you read it; null for people who are not saved contacts.",
  }),
  emails: Schema.Array(
    Schema.Struct({ ...Labelled.fields, display_name: Some, ...marks })
  ),
  events: Schema.Array(
    Schema.Struct({ date: DateText, ...marks, type: Maybe })
  ).annotate({ description: "Significant dates, such as an anniversary." }),
  internet_calls: Schema.Array(Marked).annotate({
    description: "SIP addresses for internet calls.",
  }),
  labels: Schema.Array(Schema.String).annotate({
    description:
      "The contact groups (labels) the contact is in, as resource names, such as contactGroups/myContacts.",
  }),
  name_parts: Schema.NullOr(
    Schema.Struct({
      family: Maybe,
      from_profile: FromProfile,
      given: Maybe,
      middle: Maybe,
      phonetic_family: Maybe,
      phonetic_full: Some,
      phonetic_given: Maybe,
      phonetic_middle: Maybe,
      phonetic_prefix: Some,
      phonetic_suffix: Some,
      prefix: Maybe,
      suffix: Maybe,
      unstructured: Some,
    })
  ),
  nicknames: Schema.Array(
    Schema.Union([
      Schema.String,
      Schema.Struct({ ...marks, type: Some, value: Schema.String }),
    ])
  ).annotate({
    description:
      "Each by itself, or as { value, type, main, from_profile } where it has one of these.",
  }),
  phones: Schema.Array(Marked),
  organizations: Schema.Array(
    Schema.Struct({
      cost_center: Some,
      current: Schema.optionalKey(Schema.Boolean),
      department: Maybe,
      domain: Some,
      end_date: SomeDate,
      full_time_millipercent: Schema.optionalKey(Schema.Int),
      job_description: Some,
      location: Some,
      ...marks,
      name: Maybe,
      phonetic_name: Some,
      start_date: SomeDate,
      symbol: Some,
      title: Maybe,
      type: Some,
    })
  ).annotate({ description: "Where they work or worked." }),
  relations: Schema.Array(
    Schema.Struct({ ...marks, person: Schema.String, type: Maybe })
  ).annotate({ description: "Related people, such as a spouse or a manager." }),
  websites: Schema.Array(Marked),
});
export type PersonDetails = typeof PersonDetails.Type;

/** A part of an entry; null takes away the one it has. */
const part = <S extends Schema.Top>(of: S) =>
  Schema.optionalKey(Schema.NullOr(of));
const Text = part(Schema.String);

type MayBeMain = string | { readonly main?: boolean };

/** Whether an entry of a write says that it is the main one of its field. */
export const isMain = (entry: MayBeMain) =>
  !Predicate.isString(entry) && entry.main === true;

const main = Schema.optionalKey(
  Schema.Boolean.annotate({
    description:
      "true for the contact's main one of these, at most one; without it Google chooses for a new contact, and a change keeps the mark or asks.",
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
  type: part(
    Schema.String.annotate({ description: "Such as home, work or mobile." })
  ),
  value: Schema.NonEmptyString,
});
const dayFields = {
  day: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 31, minimum: 1 }))
  ),
  month: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 12, minimum: 1 }))
  ),
  year: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ maximum: 9999, minimum: 1 }))
  ),
};
interface DayParts {
  readonly day?: number;
  readonly month?: number;
  readonly year?: number;
}
const DAYS =
  "A day and month, with or without the year; a year; or a year and month.";
const isDay = ({ day, month, year }: DayParts) =>
  day === undefined ? year !== undefined : month !== undefined;
const Day = Schema.Struct(dayFields)
  .check(Schema.makeFilter((date) => (isDay(date) ? undefined : DAYS)))
  .annotate({ description: DAYS });
const Birthday = Schema.Struct({
  day: part(dayFields.day.schema),
  month: part(dayFields.month.schema),
  text: part(
    Schema.NonEmptyString.annotate({
      description:
        "The birthday in words, which Google keeps from old contacts; give a date instead.",
    })
  ),
  year: part(dayFields.year.schema),
}).check(
  Schema.makeFilter(({ text, ...date }) => {
    const known = {
      ...(Predicate.isNotNullish(date.day) && { day: date.day }),
      ...(Predicate.isNotNullish(date.month) && { month: date.month }),
      ...(Predicate.isNotNullish(date.year) && { year: date.year }),
    };
    return isDay(known) ||
      (Predicate.isNotNullish(text) && Object.keys(known).length === 0)
      ? undefined
      : DAYS;
  })
);

/**
 * What a write may set on a saved contact: every field of Google Contacts' edit form. A list
 * given is all of that field, so passing emails replaces every email address; a field left out is
 * not touched. In a change, an entry keeps the parts it does not name (../keeps.ts).
 */
export const ContactFields = Schema.Struct({
  addresses: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
        city: Text,
        country: Text,
        country_code: part(
          Schema.String.annotate({ description: "Two letters, such as US." })
        ),
        extended: part(
          Schema.String.annotate({
            description: "The second line, such as an apartment number.",
          })
        ),
        formatted: part(
          Schema.String.annotate({
            description:
              "The whole address as one text. Leave it out for an address given in parts: Google puts it together.",
          })
        ),
        po_box: Text,
        postal_code: Text,
        region: Text,
        street: Text,
        type: Text,
      })
    )
  ),
  birthday: Schema.optionalKey(
    Schema.NullOr(Birthday).annotate({
      description: `${DAYS} null removes the birthday.`,
    })
  ),
  chat: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
        protocol: part(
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
        key: part(
          Schema.String.annotate({ description: "The field's label." })
        ),
        value: Schema.String,
      })
    )
  ),
  emails: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        ...LabelledIn.fields,
        display_name: part(
          Schema.String.annotate({ description: "The name beside it." })
        ),
      })
    )
  ),
  events: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
        date: Day,
        type: part(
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
    Schema.NullOr(
      Schema.Struct({
        family: Text,
        given: Text,
        middle: Text,
        phonetic_family: Text,
        phonetic_full: Text,
        phonetic_given: Text,
        phonetic_middle: Text,
        phonetic_prefix: Text,
        phonetic_suffix: Text,
        prefix: Text,
        suffix: Text,
        unstructured: part(
          Schema.String.annotate({
            description:
              "The whole name as one text. Leave it out for a name given in parts.",
          })
        ),
      })
    ).annotate({
      description:
        "A change keeps the parts of the name that are not given; null for one takes it away, null for the name all of it.",
    })
  ),
  nicknames: Schema.optionalKey(
    oneMain(
      Schema.Union([
        Schema.NonEmptyString,
        Schema.Struct({
          main,
          type: part(
            Schema.Literals([
              "ALTERNATE_NAME",
              "DEFAULT",
              "GPLUS",
              "INITIALS",
              "MAIDEN_NAME",
              "OTHER_NAME",
              "SHORT_NAME",
            ])
          ),
          value: Schema.NonEmptyString,
        }),
      ])
    )
  ),
  notes: Schema.optionalKey(
    Schema.NullOr(
      Schema.Union([
        Schema.String,
        Schema.Struct({
          content_type: Schema.Literals(["text_plain", "text_html"]),
          value: Schema.String,
        }),
      ])
    ).annotate({
      description:
        "Plain text, or with content_type text_html HTML; null removes the notes.",
    })
  ),
  organizations: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
        cost_center: Text,
        current: part(Schema.Boolean),
        department: Text,
        domain: Text,
        end_date: part(Day),
        full_time_millipercent: part(
          Schema.Int.annotate({ description: "100000 is full time." })
        ),
        job_description: Text,
        location: Text,
        name: Text,
        phonetic_name: Text,
        start_date: part(Day),
        symbol: Text,
        title: Text,
        type: part(
          Schema.String.annotate({ description: "Such as work or school." })
        ),
      })
    )
  ),
  phones: Schema.optionalKey(oneMain(LabelledIn)),
  relations: Schema.optionalKey(
    oneMain(
      Schema.Struct({
        main,
        person: Schema.NonEmptyString.annotate({
          description: "The related person's name.",
        }),
        type: part(
          Schema.String.annotate({ description: "Such as spouse or manager." })
        ),
      })
    )
  ),
  websites: Schema.optionalKey(oneMain(LabelledIn)),
});
export type ContactFields = typeof ContactFields.Type;
