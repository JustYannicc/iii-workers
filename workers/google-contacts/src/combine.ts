// What a merge writes: the first contact as it is, with everything of the others it does not have
// yet. Every field Google lets a change write is gone through, so what a merge loses is what
// lines.ts and the README say, and nothing else.
// https://developers.google.com/people/api/rest/v1/people
import { Equal, Predicate, Schema } from "effect";

/** A contact as Google gives it. */
export const Contact = Schema.Record(Schema.String, Schema.Json);
/** The contact, or an entry of one of its fields. */
type Parts = typeof Contact.Type;
type Json = typeof Schema.Json.Type;

// The fields updateContact writes (its updatePersonFields), as Google lists them:
// https://developers.google.com/people/api/rest/v1/people/updateContact#query-parameters
/** Lists: the first contact's entries, then those of the others that say more. */
const LISTS = [
  "addresses",
  "calendarUrls",
  "clientData",
  "emailAddresses",
  "events",
  "externalIds",
  "imClients",
  "interests",
  "locales",
  "locations",
  "memberships",
  "miscKeywords",
  "nicknames",
  "occupations",
  "organizations",
  "phoneNumbers",
  "relations",
  "sipAddresses",
  "urls",
  "userDefined",
] as const;
/** Fields a contact holds once: the first contact's stays, another's fills in where it has none. */
const SINGLES = ["birthdays", "genders", "names"] as const;
/** Everything a merge reads: what it writes, the notes, and the sources an update carries back. */
export const MERGE_FIELDS = [
  ...LISTS,
  ...SINGLES,
  "biographies",
  "metadata",
].join(",");

/** What Google works out from the other parts of an entry, or says of where it comes from. */
const WORKED_OUT = new Set([
  "canonicalForm",
  "formattedProtocol",
  "formattedType",
  "metadata",
]);

/** The parts of an entry that say something of the contact. */
const partsOf = (entry: Parts) =>
  Object.entries(entry).filter(
    ([part, value]) =>
      !WORKED_OUT.has(part) && Predicate.isNotNullish(value) && value !== ""
  );

const isEntry = Schema.is(Contact);
const isList = Schema.is(Schema.Array(Schema.Json));
/** The entries of a field that say anything. */
const entriesOf = (contact: Parts, field: string): readonly Parts[] => {
  const value = contact[field];
  return isList(value)
    ? value.filter(isEntry).filter((entry) => partsOf(entry).length > 0)
    : [];
};

/** A number and nothing beside it, such as an extension or a word. */
const isBareNumber = (value: string, canonical: string) =>
  /^[\d\s()+./-]+$/u.test(value) &&
  canonical.endsWith(value.replaceAll(/\D/gu, "").replace(/^0+/u, ""));

/** Whether a number is another one written otherwise: +44 7700 900123 and 07700 900123. */
const isSameNumber = (held: Parts, entry: Parts) =>
  Predicate.isString(entry.canonicalForm) &&
  Predicate.isString(entry.value) &&
  held.canonicalForm === entry.canonicalForm &&
  isBareNumber(entry.value, entry.canonicalForm);

/** Whether two values of a part are one, written alike but for the blanks around them. */
const isSame = (held: Json | undefined, value: Json) =>
  Predicate.isString(held) && Predicate.isString(value)
    ? held.trim() === value.trim()
    : Equal.equals(held, value);

/** Capitals tell no two email addresses apart, and may tell two of anything else apart. */
const isSameAddress = (held: Json | undefined, value: Json) =>
  Predicate.isString(held) &&
  Predicate.isString(value) &&
  held.trim().toLowerCase() === value.trim().toLowerCase();

/** Whether an entry held says everything another one does, so that the other need not be kept. */
const saysAllOf = (field: string, held: Parts, entry: Parts) =>
  partsOf(entry).every(
    ([part, value]) =>
      isSame(held[part], value) ||
      (part === "value" &&
        ((field === "emailAddresses" && isSameAddress(held.value, value)) ||
          (field === "phoneNumbers" && isSameNumber(held, entry))))
  );

const withoutMetadata = ({ metadata: _, ...entry }: Parts): Parts => entry;

/** The same, still marked as the main one of its field when it was. */
const asMain = (entry: Parts): Parts =>
  Predicate.hasProperty(entry.metadata, "sourcePrimary") &&
  entry.metadata.sourcePrimary === true
    ? { ...withoutMetadata(entry), metadata: { sourcePrimary: true } }
    : withoutMetadata(entry);

const PARAGRAPHS = /\n{2,}|<br><br>/u;
const paragraphsOf = (note: string) =>
  note
    .split(PARAGRAPHS)
    .map((part) => part.trim())
    .filter((part) => part !== "");

/**
 * The first contact's note as it is, and below it each paragraph of the others' that is not in it
 * yet, so merging again after a failed delete does not repeat them. It stays HTML only when every
 * note was.
 */
const notesOf = (kept: Parts, others: readonly Parts[]) => {
  const textIn = (contact: Parts) =>
    entriesOf(contact, "biographies").flatMap(({ value }) =>
      Predicate.isString(value) && value.trim() !== "" ? [value] : []
    );
  const own = textIn(kept);
  const seen = new Set(own.flatMap(paragraphsOf));
  const more = [...new Set(others.flatMap(textIn).flatMap(paragraphsOf))];
  const texts = [...own, ...more.filter((each) => !seen.has(each))];
  const isHtml = [kept, ...others]
    .flatMap((each) => entriesOf(each, "biographies"))
    .every((note) => note.contentType === "TEXT_HTML");
  return texts.length === 0
    ? []
    : [
        {
          contentType: isHtml ? "TEXT_HTML" : "TEXT_PLAIN",
          value: texts.join(isHtml ? "<br><br>" : "\n\n"),
        },
      ];
};

/** The fields the first contact has after a merge: its own with the others' laid beside them. */
export const combine = (kept: Parts, others: readonly Parts[]) => {
  const fields: Record<string, readonly Parts[]> = {};
  for (const field of LISTS) {
    // All of its own stay, its main one the main one: a field has at most one.
    const entries = entriesOf(kept, field).map(asMain);
    const held = [...entriesOf(kept, field)];
    for (const entry of others.flatMap((each) => entriesOf(each, field))) {
      if (!held.some((each) => saysAllOf(field, each, entry))) {
        held.push(entry);
        entries.push(withoutMetadata(entry));
      }
    }
    fields[field] = entries;
  }
  for (const field of SINGLES) {
    fields[field] = [kept, ...others]
      .flatMap((each) => entriesOf(each, field))
      .slice(0, 1)
      .map(withoutMetadata);
  }
  fields.biographies = notesOf(kept, others);
  return Object.fromEntries(
    Object.entries(fields).filter(([, entries]) => entries.length > 0)
  );
};
