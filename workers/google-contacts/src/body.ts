// The fields a write sets, as Google's Person, and the way back: what a contact holds, as the same
// fields. One table names every part Google lets a change write, so that whatever a change replaces
// can be given back to the function that replaced it; a part that is not in it is said to be lost.
// https://developers.google.com/people/api/rest/v1/people#Person
import { Predicate, Schema } from "effect";

import { ContactFields, isMain } from "./contracts/person.ts";

type Json = typeof Schema.Json.Type;

/** One entry of a field, in Google's words or in ours. */
export const Entry = Schema.Record(Schema.String, Schema.Json);
type Parts = typeof Entry.Type;

/** The parts of an entry: what a write calls each, and what Google does. */
type Table = readonly (readonly [ours: string, googles: string])[];

const LABELLED: Table = [
  ["type", "type"],
  ["value", "value"],
];

/** The fields a contact holds any number of. */
const LISTS = [
  {
    googles: "addresses",
    ours: "addresses",
    parts: [
      ["city", "city"],
      ["country", "country"],
      ["country_code", "countryCode"],
      ["extended", "extendedAddress"],
      ["formatted", "formattedValue"],
      ["po_box", "poBox"],
      ["postal_code", "postalCode"],
      ["region", "region"],
      ["street", "streetAddress"],
      ["type", "type"],
    ],
  },
  {
    googles: "emailAddresses",
    ours: "emails",
    parts: [...LABELLED, ["display_name", "displayName"]],
  },
  {
    googles: "events",
    ours: "events",
    parts: [
      ["date", "date"],
      ["type", "type"],
    ],
  },
  {
    googles: "imClients",
    ours: "chat",
    parts: [
      ["protocol", "protocol"],
      ["type", "type"],
      ["username", "username"],
    ],
  },
  { googles: "nicknames", ours: "nicknames", parts: LABELLED },
  {
    googles: "organizations",
    ours: "organizations",
    parts: [
      ["cost_center", "costCenter"],
      ["current", "current"],
      ["department", "department"],
      ["domain", "domain"],
      ["end_date", "endDate"],
      ["full_time_millipercent", "fullTimeEquivalentMillipercent"],
      ["job_description", "jobDescription"],
      ["location", "location"],
      ["name", "name"],
      ["phonetic_name", "phoneticName"],
      ["start_date", "startDate"],
      ["symbol", "symbol"],
      ["title", "title"],
      ["type", "type"],
    ],
  },
  { googles: "phoneNumbers", ours: "phones", parts: LABELLED },
  {
    googles: "relations",
    ours: "relations",
    parts: [
      ["person", "person"],
      ["type", "type"],
    ],
  },
  { googles: "sipAddresses", ours: "internet_calls", parts: LABELLED },
  { googles: "urls", ours: "websites", parts: LABELLED },
  {
    googles: "userDefined",
    ours: "custom_fields",
    parts: [
      ["key", "key"],
      ["value", "value"],
    ],
  },
] as const satisfies readonly {
  readonly googles: string;
  readonly ours: keyof ContactFields;
  readonly parts: Table;
}[];

const NAME: Table = [
  ["family", "familyName"],
  ["given", "givenName"],
  ["middle", "middleName"],
  ["phonetic_family", "phoneticFamilyName"],
  ["phonetic_full", "phoneticFullName"],
  ["phonetic_given", "phoneticGivenName"],
  ["phonetic_middle", "phoneticMiddleName"],
  ["phonetic_prefix", "phoneticHonorificPrefix"],
  ["phonetic_suffix", "phoneticHonorificSuffix"],
  ["prefix", "honorificPrefix"],
  ["suffix", "honorificSuffix"],
  ["unstructured", "unstructuredName"],
];
const BIRTHDAY: Table = [
  ["date", "date"],
  ["text", "text"],
];
const NOTES: Table = [
  ["content_type", "contentType"],
  ["value", "value"],
];

/** An entry's parts under their other names. */
const renamed = (
  entry: Parts,
  names: readonly (readonly [from: string, to: string])[]
): Parts =>
  Object.fromEntries(
    names.flatMap(([from, to]) => {
      const part = entry[from];
      // null takes a part away: Google keeps none it is not sent.
      return part === undefined || part === null ? [] : [[to, part]];
    })
  );

const listed = (entry: Parts | string, parts: Table): Parts => {
  if (Predicate.isString(entry)) {
    return { value: entry };
  }
  // For the contact itself, not its profile: https://developers.google.com/people/api/rest/v1/people#fieldmetadata
  return isMain(entry)
    ? { ...renamed(entry, parts), metadata: { sourcePrimary: true } }
    : renamed(entry, parts);
};

const birthdayOf = ({
  text,
  ...date
}: NonNullable<ContactFields["birthday"]>): Parts => {
  const known = Object.fromEntries(
    Object.entries(date).filter(([, part]) => Predicate.isNotNullish(part))
  );
  return {
    ...(Object.keys(known).length > 0 && { date: known }),
    ...(Predicate.isNotNullish(text) && { text }),
  };
};

const notesOf = (notes: NonNullable<ContactFields["notes"]>): Parts =>
  Predicate.isString(notes)
    ? { contentType: "TEXT_PLAIN", value: notes }
    : { contentType: notes.content_type.toUpperCase(), value: notes.value };

/** What a field a contact holds once is written as; null removes it. */
const once = <V>(value: V | null, write: (value: V) => Parts) =>
  value === null ? [] : [write(value)];

/**
 * The fields a write sets, as Google's Person, and the Person fields they replace. A field left
 * out is in neither.
 */
export const bodyOf = (fields: ContactFields) => {
  const body: Record<string, readonly Parts[]> = {};
  for (const { googles, ours, parts } of LISTS) {
    const entries: readonly (Parts | string)[] | undefined = fields[ours];
    if (entries !== undefined) {
      body[googles] = entries.map((entry) => listed(entry, parts));
    }
  }
  const { birthday, labels, name, notes } = fields;
  if (birthday !== undefined) {
    body.birthdays = once(birthday, birthdayOf);
  }
  if (labels !== undefined) {
    body.memberships = labels.map((label) => ({
      contactGroupMembership: { contactGroupResourceName: label },
    }));
  }
  if (name !== undefined) {
    body.names = once(name, (each) => renamed(each, NAME));
  }
  if (notes !== undefined) {
    body.biographies = once(notes, notesOf);
  }
  return { body, mask: Object.keys(body).toSorted() };
};

/** What Google adds on reading and takes from nobody. */
const GOOGLES_OWN = new Set([
  "canonicalForm",
  "displayNameLastFirst",
  "formattedProtocol",
  "formattedType",
  "metadata",
]);

const isEntry = Schema.is(Entry);

/** A date without the zeros by which Google says that a part of it is not known. */
const withoutZeros = (part: Json): Json =>
  isEntry(part)
    ? Object.fromEntries(Object.entries(part).filter(([, each]) => each !== 0))
    : part;

/** What is held in a field, in our words, and the parts there is no word for. */
interface Held {
  readonly entries: readonly Parts[];
  readonly lost: readonly string[];
}

const heldIn = (
  entries: readonly Parts[],
  parts: Table,
  adds: readonly string[] = []
): Held => {
  const known = new Set([
    ...parts.map(([, googles]) => googles),
    ...GOOGLES_OWN,
    ...adds,
  ]);
  return {
    entries: entries.map((entry) => {
      const { metadata } = entry;
      const ours = renamed(
        Object.fromEntries(
          Object.entries(entry).map(([key, part]) => [key, withoutZeros(part)])
        ),
        parts.map(([mine, googles]) => [googles, mine])
      );
      return Predicate.hasProperty(metadata, "sourcePrimary") &&
        metadata.sourcePrimary === true
        ? { ...ours, main: true }
        : ours;
    }),
    lost: entries.flatMap((entry) =>
      Object.keys(entry).filter((key) => !known.has(key))
    ),
  };
};

/** The one entry of a field a contact holds once, without a mark that it is the main one. */
const onlyOf = ({ entries: [entry, ...more], lost }: Held) => {
  const { main: _, ...only } = entry ?? {};
  return {
    lost: more.length === 0 ? lost : [...lost, "more than one"],
    only: entry === undefined ? null : only,
  };
};

const labelOf = ({ contactGroupMembership: group }: Parts) =>
  isEntry(group) ? group.contactGroupResourceName : undefined;

/** The groups a contact is in. Being of the same organization is Google's to say and no group. */
const labelsIn = (entries: readonly Parts[]) => {
  const groups = entries.filter((each) => each.domainMembership === undefined);
  const labels = groups.flatMap((each) => labelOf(each) ?? []);
  return {
    labels,
    lost: labels.length === groups.length ? [] : ["a group without a name"],
  };
};

/** Notes as a write takes them: plain text by itself. */
const noteIn = ({ content_type = "TEXT_PLAIN", value = "" }: Parts): Json =>
  Predicate.isString(content_type) && content_type !== "TEXT_PLAIN"
    ? { content_type: content_type.toLowerCase(), value }
    : value;

/** A field in our words, before it is held against what a write takes. */
interface Ours {
  readonly lost: readonly string[];
  readonly name: keyof ContactFields;
  readonly value: Json;
}

/** What Google's `field` holds, by the name a write has for it, as the write would take it. */
const oursOf = (field: string, entries: readonly Parts[]): Ours => {
  const list = LISTS.find(({ googles }) => googles === field);
  if (list !== undefined) {
    const held = heldIn(entries, list.parts);
    return { lost: held.lost, name: list.ours, value: held.entries };
  }
  if (field === "memberships") {
    const { labels, lost } = labelsIn(entries);
    return { lost, name: "labels", value: labels };
  }
  if (field === "names") {
    const { lost, only } = onlyOf(heldIn(entries, NAME, ["displayName"]));
    // Google puts displayName together from the others: with none of them nothing could make it again.
    const isShownOnly = only !== null && Object.keys(only).length === 0;
    return {
      lost: isShownOnly ? [...lost, "displayName"] : lost,
      name: "name",
      value: only,
    };
  }
  if (field === "birthdays") {
    const { lost, only } = onlyOf(heldIn(entries, BIRTHDAY));
    const { date = {}, ...text } = only ?? {};
    return {
      lost,
      name: "birthday",
      value: only === null ? null : Object.assign(text, date),
    };
  }
  const { lost, only } = onlyOf(heldIn(entries, NOTES));
  return { lost, name: "notes", value: only === null ? null : noteIn(only) };
};

const isTaken = Schema.is(ContactFields);

/**
 * What Google's `field` holds, by the name and in the words a write has for it, so that giving it to
 * one puts it back; and the parts of it no write could put back.
 */
export const heldBy = (field: string, entries: readonly Parts[]) => {
  const { lost, name, value } = oursOf(field, entries);
  const parts = [...new Set(lost)].map((part) => `${name}: ${part}`);
  return {
    lost: parts.length === 0 && !isTaken({ [name]: value }) ? [name] : parts,
    name,
    value,
  };
};
