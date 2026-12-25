/* oxlint-disable no-redeclare -- a schema and its type share a name. */
// Google's Person, as the People API answers it, and how it becomes this worker's person.
import { given } from "connect/service";
import { Option, Schema } from "effect";

import type { Person, PersonDetails } from "./contracts/person.ts";

/** What every person in a list is read with. */
export const LIST_FIELDS =
  "names,emailAddresses,phoneNumbers,organizations,photos";
/** And one person on their own: everything of the edit form, and the sources an update needs. */
export const DETAIL_FIELDS = `${LIST_FIELDS},addresses,birthdays,biographies,nicknames,urls,relations,events,userDefined,imClients,sipAddresses,memberships,metadata`;

// The parts of Google's Person this worker reads; the rest is dropped.
// https://developers.google.com/people/api/rest/v1/people#Person
const Metadata = Schema.optionalKey(
  Schema.Struct({
    primary: Schema.optionalKey(Schema.Boolean),
    source: Schema.optionalKey(
      Schema.Struct({ type: Schema.optionalKey(Schema.String) })
    ),
    sourcePrimary: Schema.optionalKey(Schema.Boolean),
  })
);
/** An entry, for what Google says of where it comes from. */
const Sourced = Schema.Struct({ metadata: Metadata });
type Sourced = typeof Sourced.Type;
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
    countryCode: Text,
    extendedAddress: Text,
    formattedValue: Text,
    poBox: Text,
    postalCode: Text,
    region: Text,
    streetAddress: Text,
    type: Text,
  }),
  biographies: Many({ contentType: Text, value: Text }),
  birthdays: Many({ date: GoogleDate, text: Text }),
  emailAddresses: Many({ displayName: Text, type: Text, value: Text }),
  events: Many({ date: GoogleDate, type: Text }),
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
    phoneticFullName: Text,
    phoneticGivenName: Text,
    phoneticHonorificPrefix: Text,
    phoneticHonorificSuffix: Text,
    phoneticMiddleName: Text,
    unstructuredName: Text,
  }),
  nicknames: Many({ type: Text, value: Text }),
  organizations: Many({
    costCenter: Text,
    current: Schema.optionalKey(Schema.Boolean),
    department: Text,
    domain: Text,
    endDate: GoogleDate,
    fullTimeEquivalentMillipercent: Schema.optionalKey(Schema.Int),
    jobDescription: Text,
    location: Text,
    name: Text,
    phoneticName: Text,
    startDate: GoogleDate,
    symbol: Text,
    title: Text,
    type: Text,
  }),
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
    | readonly (Sourced & {
        readonly type?: string;
        readonly value?: string;
      })[]
    | undefined
) =>
  primaryFirst(entries).flatMap((each) =>
    each.value === undefined
      ? []
      : [{ type: each.type ?? null, value: each.value }]
  );

const isOwn = ({ metadata }: Sourced) => metadata?.source?.type === "CONTACT";

/** The contact's own entries first, its main one ahead; then a profile's, the primary ahead. */
const rankOf = (entry: Sourced) => {
  if (isOwn(entry)) {
    return entry.metadata?.sourcePrimary === true ? 0 : 1;
  }
  return entry.metadata?.primary === true ? 2 : 3;
};

/**
 * Entries in the order google-contacts::people::get shows them, which an update, reading only the
 * contact's own, counts them in too.
 */
const ownFirst = <A extends Sourced>(entries: readonly A[] | undefined): A[] =>
  (entries ?? []).toSorted((a, b) => rankOf(a) - rankOf(b));

const sourcedOf = Schema.decodeUnknownOption(Sourced);

/** The place of each entry in that order, from 1. */
export const placesOf = (entries: readonly unknown[]) => {
  const shown = ownFirst(
    entries.map((entry, at) => ({
      at,
      ...Option.getOrElse(sourcedOf(entry), () => ({})),
    }))
  ).map(({ at }) => at);
  return entries.map((_, at) => shown.indexOf(at) + 1);
};

const PROFILES = new Set(["ACCOUNT", "DOMAIN_PROFILE", "PROFILE"]);

/** Whether an entry is not the contact's own but a profile's. */
const sourceOf = ({ metadata }: Sourced) =>
  given({
    from_profile: PROFILES.has(metadata?.source?.type ?? "") ? true : undefined,
  });

/** The same, and whether it is the contact's main one of its field. */
const marksOf = (entry: Sourced) => ({
  ...sourceOf(entry),
  ...given({
    main:
      isOwn(entry) && entry.metadata?.sourcePrimary === true ? true : undefined,
  }),
});

/** The same as `labelled`, with those marks. */
const marked = (entries: Parameters<typeof labelled>[0]) =>
  ownFirst(entries).flatMap((each) =>
    labelled([each]).map((entry) => ({ ...entry, ...marksOf(each) }))
  );

/** Nicknames as a write takes them: by themselves, or with their type and marks where they have one. */
const nicknamesOf = ({ nicknames }: GooglePerson) =>
  ownFirst(nicknames).flatMap((each) => {
    if (each.value === undefined) {
      return [];
    }
    const more = given({ type: each.type, ...marksOf(each) });
    return [
      Object.keys(more).length === 0
        ? each.value
        : { value: each.value, ...more },
    ];
  });

/** A name of blanks alone is none. */
const shownName = (name = "") => (name.trim() === "" ? null : name);

export const personOf = (person: GooglePerson): Person => ({
  emails: labelled(person.emailAddresses),
  name: shownName(primaryFirst(person.names)[0]?.displayName),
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

/** A date as YYYY-MM-DD, --MM-DD without a year, YYYY-MM or YYYY; null for none. Zero is unknown. */
export const dateOf = (
  date: { year?: number; month?: number; day?: number } | undefined
) => {
  const { day = 0, month = 0, year = 0 } = date ?? {};
  if (year === 0 && (month === 0 || day === 0)) {
    return null;
  }
  const parts = [
    year === 0 ? "-" : String(year).padStart(4, "0"),
    ...(month === 0 ? [] : [two(month)]),
    ...(month === 0 || day === 0 ? [] : [two(day)]),
  ];
  return parts.join("-");
};

/** The etag of a saved contact's CONTACT source, which an update must match. */
export const etagOf = (person: GooglePerson): string | null =>
  person.metadata?.sources?.find((each) => each.type === "CONTACT")?.etag ??
  null;

const namePartsOf = (person: GooglePerson) => {
  const [name] = ownFirst(person.names);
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
        ...given({
          phonetic_full: name.phoneticFullName,
          phonetic_prefix: name.phoneticHonorificPrefix,
          phonetic_suffix: name.phoneticHonorificSuffix,
          unstructured: name.unstructuredName,
        }),
        ...sourceOf(name),
      };
};

export const detailsOf = (person: GooglePerson): PersonDetails => ({
  ...personOf(person),
  phones: marked(person.phoneNumbers),
  addresses: ownFirst(person.addresses).map((each) => ({
    city: each.city ?? null,
    country: each.country ?? null,
    formatted: each.formattedValue ?? null,
    postal_code: each.postalCode ?? null,
    region: each.region ?? null,
    street: each.streetAddress ?? null,
    type: each.type ?? null,
    ...given({
      country_code: each.countryCode,
      extended: each.extendedAddress,
      po_box: each.poBox,
    }),
    ...marksOf(each),
  })),
  biographies: ownFirst(person.biographies).flatMap((each) =>
    each.value === undefined
      ? []
      : [
          {
            content_type: CONTENT_TYPES[each.contentType ?? ""] ?? null,
            value: each.value,
            ...sourceOf(each),
          },
        ]
  ),
  birthdays: ownFirst(person.birthdays).map((each) => ({
    date: dateOf(each.date),
    text: each.text ?? null,
    ...sourceOf(each),
  })),
  chat: ownFirst(person.imClients).flatMap((each) =>
    each.username === undefined
      ? []
      : [
          {
            protocol: each.protocol ?? null,
            type: each.type ?? null,
            username: each.username,
            ...marksOf(each),
          },
        ]
  ),
  custom_fields: ownFirst(person.userDefined).flatMap((each) =>
    each.key === undefined && each.value === undefined
      ? []
      : [{ key: each.key ?? "", value: each.value ?? "", ...marksOf(each) }]
  ),
  emails: ownFirst(person.emailAddresses).flatMap((each) =>
    each.value === undefined
      ? []
      : [
          {
            type: each.type ?? null,
            value: each.value,
            ...given({ display_name: each.displayName }),
            ...marksOf(each),
          },
        ]
  ),
  etag: etagOf(person),
  events: ownFirst(person.events).map((each) => ({
    date: dateOf(each.date),
    type: each.type ?? null,
    ...marksOf(each),
  })),
  internet_calls: marked(person.sipAddresses),
  labels: (person.memberships ?? []).flatMap((each) => {
    const name = each.contactGroupMembership?.contactGroupResourceName;
    return name === undefined ? [] : [name];
  }),
  name_parts: namePartsOf(person),
  nicknames: nicknamesOf(person),
  organizations: ownFirst(person.organizations).map((each) => ({
    department: each.department ?? null,
    name: each.name ?? null,
    title: each.title ?? null,
    ...given({
      cost_center: each.costCenter,
      current: each.current,
      domain: each.domain,
      end_date: dateOf(each.endDate) ?? undefined,
      full_time_millipercent: each.fullTimeEquivalentMillipercent,
      job_description: each.jobDescription,
      location: each.location,
      phonetic_name: each.phoneticName,
      start_date: dateOf(each.startDate) ?? undefined,
      symbol: each.symbol,
      type: each.type,
    }),
    ...marksOf(each),
  })),
  relations: ownFirst(person.relations).flatMap((each) =>
    each.person === undefined
      ? []
      : [{ person: each.person, type: each.type ?? null, ...marksOf(each) }]
  ),
  websites: marked(person.urls),
});

// https://developers.google.com/people/api/rest/v1/PersonResponse
export const PersonResponse = Schema.Struct({
  person: Schema.optionalKey(GooglePerson),
  requestedResourceName: Text,
  status: Schema.optionalKey(
    Schema.Struct({ code: Schema.optionalKey(Schema.Int) })
  ),
});
