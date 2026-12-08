/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Google's Person, as the People API answers it, and how it becomes this worker's person.
import { Schema } from "effect";

import type { Person, PersonDetails } from "./contracts/person.ts";

/** What every person in a list is read with. */
export const LIST_FIELDS =
  "names,emailAddresses,phoneNumbers,organizations,photos";
/** And one person on their own: everything of the edit form, and the sources an update needs. */
export const DETAIL_FIELDS = `${LIST_FIELDS},addresses,birthdays,biographies,nicknames,fileAses,urls,relations,events,userDefined,imClients,sipAddresses,memberships,metadata`;

// The parts of Google's Person this worker reads; the rest is dropped.
// https://developers.google.com/people/api/rest/v1/people#Person
const Metadata = Schema.optionalKey(
  Schema.Struct({ primary: Schema.optionalKey(Schema.Boolean) })
);
export const Text = Schema.optionalKey(Schema.String);
const Many = <F extends Schema.Struct.Fields>(fields: F) =>
  Schema.optionalKey(
    Schema.Array(Schema.Struct({ ...fields, metadata: Metadata }))
  );
const GoogleDate = Schema.optionalKey(
  Schema.Struct({
    day: Schema.optionalKey(Schema.Int),
    month: Schema.optionalKey(Schema.Int),
    year: Schema.optionalKey(Schema.Int),
  })
);

export const GooglePerson = Schema.Struct({
  addresses: Many({
    city: Text,
    country: Text,
    formattedValue: Text,
    postalCode: Text,
    region: Text,
    streetAddress: Text,
    type: Text,
  }),
  biographies: Many({ contentType: Text, value: Text }),
  birthdays: Many({ date: GoogleDate, text: Text }),
  emailAddresses: Many({ type: Text, value: Text }),
  events: Many({ date: GoogleDate, type: Text }),
  fileAses: Many({ value: Text }),
  imClients: Many({ protocol: Text, type: Text, username: Text }),
  memberships: Many({
    contactGroupMembership: Schema.optionalKey(
      Schema.Struct({ contactGroupResourceName: Text })
    ),
  }),
  // A person's sources; a saved contact's CONTACT source carries the etag an update must match.
  metadata: Schema.optionalKey(
    Schema.Struct({
      sources: Schema.optionalKey(
        Schema.Array(Schema.Struct({ etag: Text, type: Text }))
      ),
    })
  ),
  names: Many({
    displayName: Text,
    familyName: Text,
    givenName: Text,
    honorificPrefix: Text,
    honorificSuffix: Text,
    middleName: Text,
    phoneticFamilyName: Text,
    phoneticGivenName: Text,
    phoneticMiddleName: Text,
  }),
  nicknames: Many({ value: Text }),
  organizations: Many({ department: Text, name: Text, title: Text }),
  phoneNumbers: Many({ type: Text, value: Text }),
  photos: Many({ default: Schema.optionalKey(Schema.Boolean), url: Text }),
  relations: Many({ person: Text, type: Text }),
  resourceName: Schema.String,
  sipAddresses: Many({ type: Text, value: Text }),
  urls: Many({ type: Text, value: Text }),
  userDefined: Many({ key: Text, value: Text }),
});
export type GooglePerson = typeof GooglePerson.Type;

/** The primary entries first, as Google marks them, then the rest in Google's order. */
const primaryFirst = <
  A extends { readonly metadata?: { readonly primary?: boolean } },
>(
  entries: readonly A[] | undefined
): A[] =>
  (entries ?? []).toSorted(
    (a, b) =>
      Number(b.metadata?.primary === true) -
      Number(a.metadata?.primary === true)
  );

/** Entries that have a value, as `{ type, value }`. */
const labelled = (
  entries:
    | readonly {
        readonly type?: string;
        readonly value?: string;
        readonly metadata?: { readonly primary?: boolean };
      }[]
    | undefined
) =>
  primaryFirst(entries).flatMap((each) =>
    each.value === undefined
      ? []
      : [{ type: each.type ?? null, value: each.value }]
  );

const values = (
  entries:
    | readonly {
        readonly value?: string;
        readonly metadata?: { readonly primary?: boolean };
      }[]
    | undefined
) =>
  primaryFirst(entries).flatMap((each) =>
    each.value === undefined ? [] : [each.value]
  );

export const personOf = (person: GooglePerson): Person => ({
  emails: labelled(person.emailAddresses),
  name: primaryFirst(person.names)[0]?.displayName ?? null,
  organizations: primaryFirst(person.organizations).map((each) => ({
    department: each.department ?? null,
    name: each.name ?? null,
    title: each.title ?? null,
  })),
  phones: labelled(person.phoneNumbers),
  photo_url:
    primaryFirst(person.photos).find(
      (each) => each.default !== true && each.url !== undefined
    )?.url ?? null,
  resource_name: person.resourceName,
});

// https://developers.google.com/people/api/rest/v1/people#contenttype
const CONTENT_TYPES: Record<string, "text_plain" | "text_html"> = {
  TEXT_HTML: "text_html",
  TEXT_PLAIN: "text_plain",
};

const two = (value: number) => String(value).padStart(2, "0");

/** A date as YYYY-MM-DD, --MM-DD without a year, or null without a month and day. */
export const dateOf = (
  date: { year?: number; month?: number; day?: number } | undefined
) => {
  if (date?.month === undefined || date.day === undefined) {
    return null;
  }
  const monthDay = `${two(date.month)}-${two(date.day)}`;
  return date.year === undefined
    ? `--${monthDay}`
    : `${String(date.year).padStart(4, "0")}-${monthDay}`;
};

/** The etag of a saved contact's CONTACT source, which an update must match. */
export const etagOf = (person: GooglePerson): string | null =>
  person.metadata?.sources?.find((each) => each.type === "CONTACT")?.etag ??
  null;

const namePartsOf = (person: GooglePerson) => {
  const [name] = primaryFirst(person.names);
  return name === undefined
    ? null
    : {
        family: name.familyName ?? null,
        given: name.givenName ?? null,
        middle: name.middleName ?? null,
        phonetic_family: name.phoneticFamilyName ?? null,
        phonetic_given: name.phoneticGivenName ?? null,
        phonetic_middle: name.phoneticMiddleName ?? null,
        prefix: name.honorificPrefix ?? null,
        suffix: name.honorificSuffix ?? null,
      };
};

export const detailsOf = (person: GooglePerson): PersonDetails => ({
  ...personOf(person),
  addresses: primaryFirst(person.addresses).map((each) => ({
    city: each.city ?? null,
    country: each.country ?? null,
    formatted: each.formattedValue ?? null,
    postal_code: each.postalCode ?? null,
    region: each.region ?? null,
    street: each.streetAddress ?? null,
    type: each.type ?? null,
  })),
  biographies: primaryFirst(person.biographies).flatMap((each) =>
    each.value === undefined
      ? []
      : [
          {
            content_type: CONTENT_TYPES[each.contentType ?? ""] ?? null,
            value: each.value,
          },
        ]
  ),
  birthdays: primaryFirst(person.birthdays).map((each) => ({
    date: dateOf(each.date),
    text: each.text ?? null,
  })),
  chat: primaryFirst(person.imClients).flatMap((each) =>
    each.username === undefined
      ? []
      : [
          {
            protocol: each.protocol ?? null,
            type: each.type ?? null,
            username: each.username,
          },
        ]
  ),
  custom_fields: primaryFirst(person.userDefined).flatMap((each) =>
    each.key === undefined ? [] : [{ key: each.key, value: each.value ?? "" }]
  ),
  etag: etagOf(person),
  events: primaryFirst(person.events).map((each) => ({
    date: dateOf(each.date),
    type: each.type ?? null,
  })),
  file_as: values(person.fileAses)[0] ?? null,
  internet_calls: labelled(person.sipAddresses),
  labels: (person.memberships ?? []).flatMap((each) => {
    const name = each.contactGroupMembership?.contactGroupResourceName;
    return name === undefined ? [] : [name];
  }),
  name_parts: namePartsOf(person),
  nicknames: values(person.nicknames),
  relations: primaryFirst(person.relations).flatMap((each) =>
    each.person === undefined
      ? []
      : [{ person: each.person, type: each.type ?? null }]
  ),
  websites: labelled(person.urls),
});

// https://developers.google.com/people/api/rest/v1/PersonResponse
export const PersonResponse = Schema.Struct({
  person: Schema.optionalKey(GooglePerson),
  requestedResourceName: Text,
  status: Schema.optionalKey(Schema.Struct({ message: Text })),
});
