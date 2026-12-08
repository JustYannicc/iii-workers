/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Google's Person, as the People API answers it, and how it becomes this worker's person.
import { Schema } from "effect";
import { given } from "signalbox-connect/service";

import type {
  ContactFields,
  Person,
  PersonDetails,
} from "./contracts/shared.ts";

/** What every person in a list is read with. */
export const LIST_FIELDS =
  "names,emailAddresses,phoneNumbers,organizations,photos";
/** And one person on their own, with the sources whose etag guards a change. */
export const DETAIL_FIELDS = `${LIST_FIELDS},addresses,birthdays,biographies,metadata`;

// The parts of Google's Person this worker reads; the rest is dropped.
// https://developers.google.com/people/api/rest/v1/people#Person
const Metadata = Schema.optionalKey(
  Schema.Struct({ primary: Schema.optionalKey(Schema.Boolean) })
);
export const Text = Schema.optionalKey(Schema.String);
export const GooglePerson = Schema.Struct({
  addresses: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        city: Text,
        country: Text,
        formattedValue: Text,
        metadata: Metadata,
        postalCode: Text,
        region: Text,
        streetAddress: Text,
        type: Text,
      })
    )
  ),
  biographies: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({ contentType: Text, metadata: Metadata, value: Text })
    )
  ),
  birthdays: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        date: Schema.optionalKey(
          Schema.Struct({
            day: Schema.optionalKey(Schema.Int),
            month: Schema.optionalKey(Schema.Int),
            year: Schema.optionalKey(Schema.Int),
          })
        ),
        metadata: Metadata,
        text: Text,
      })
    )
  ),
  emailAddresses: Schema.optionalKey(
    Schema.Array(Schema.Struct({ metadata: Metadata, type: Text, value: Text }))
  ),
  names: Schema.optionalKey(
    Schema.Array(Schema.Struct({ displayName: Text, metadata: Metadata }))
  ),
  organizations: Schema.optionalKey(
    Schema.Array(Schema.Struct({ metadata: Metadata, name: Text, title: Text }))
  ),
  phoneNumbers: Schema.optionalKey(
    Schema.Array(Schema.Struct({ metadata: Metadata, type: Text, value: Text }))
  ),
  photos: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        default: Schema.optionalKey(Schema.Boolean),
        metadata: Metadata,
        url: Text,
      })
    )
  ),
  // A person's sources; a saved contact's CONTACT source carries the etag an update must match.
  metadata: Schema.optionalKey(
    Schema.Struct({
      sources: Schema.optionalKey(
        Schema.Array(Schema.Struct({ etag: Text, type: Text }))
      ),
    })
  ),
  resourceName: Schema.String,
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

export const personOf = (person: GooglePerson): Person => ({
  emails: labelled(person.emailAddresses),
  name: primaryFirst(person.names)[0]?.displayName ?? null,
  organizations: primaryFirst(person.organizations).map((each) => ({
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

/** A birthday as YYYY-MM-DD, --MM-DD without a year, or null without a month and day. */
const dateOf = (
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

export const detailsOf = (person: GooglePerson): PersonDetails => ({
  ...personOf(person),
  etag: etagOf(person),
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
});

// https://developers.google.com/people/api/rest/v1/PersonResponse
export const PersonResponse = Schema.Struct({
  person: Schema.optionalKey(GooglePerson),
  requestedResourceName: Text,
  status: Schema.optionalKey(Schema.Struct({ message: Text })),
});

const labelledIn = (
  entries: readonly { readonly value: string; readonly type?: string }[]
) => entries.map((each) => given({ type: each.type, value: each.value }));

/**
 * The fields a write sets, as Google's Person, and the Person fields they replace (an update's
 * updatePersonFields). A field left out is in neither.
 */
export const bodyOf = (fields: ContactFields) => {
  const body: Record<string, unknown> = {};
  if (fields.name !== undefined) {
    body.names = [
      given({
        familyName: fields.name.family,
        givenName: fields.name.given,
        middleName: fields.name.middle,
      }),
    ];
  }
  if (fields.emails !== undefined) {
    body.emailAddresses = labelledIn(fields.emails);
  }
  if (fields.phones !== undefined) {
    body.phoneNumbers = labelledIn(fields.phones);
  }
  if (fields.organizations !== undefined) {
    body.organizations = fields.organizations.map((each) =>
      given({ department: each.department, name: each.name, title: each.title })
    );
  }
  if (fields.addresses !== undefined) {
    body.addresses = fields.addresses.map((each) =>
      given({
        city: each.city,
        country: each.country,
        postalCode: each.postal_code,
        region: each.region,
        streetAddress: each.street,
        type: each.type,
      })
    );
  }
  if (fields.birthday !== undefined) {
    body.birthdays =
      fields.birthday === null
        ? []
        : [
            {
              date: given({
                day: fields.birthday.day,
                month: fields.birthday.month,
                year: fields.birthday.year,
              }),
            },
          ];
  }
  if (fields.notes !== undefined) {
    body.biographies =
      fields.notes === null
        ? []
        : [{ contentType: "TEXT_PLAIN", value: fields.notes }];
  }
  return { body, mask: Object.keys(body).toSorted() };
};
