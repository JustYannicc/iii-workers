/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Google's Person, as the People API answers it, and how it becomes this worker's person.
import { Schema } from "effect";

import type { Person, PersonDetails } from "./contracts.ts";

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
});
