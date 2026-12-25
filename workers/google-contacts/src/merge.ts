// Merging contacts, as Google Contacts' Merge does it, with the API's own reads, one update and
// one delete. Every field Google lets a change write is read and carried over, so deleting the
// other contacts loses nothing a change could have kept.
import { Effect, Predicate, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";
import { requirePersonApproval } from "person-approval";

import { changedSince } from "./changes.ts";
import { describeMergePeople, mergePeople } from "./contracts/deletes.ts";
import { mergeLine } from "./lines.ts";
import { personAt, stillCalled } from "./people.ts";
import { DETAIL_FIELDS, detailsOf, GooglePerson } from "./person.ts";
import { service } from "./service.ts";
import { describing, takesAll } from "./takes.ts";

const Raw = Schema.Record(Schema.String, Schema.Unknown);

// The fields updateContact writes (its updatePersonFields), as Google lists them:
// https://developers.google.com/people/api/rest/v1/people/updateContact#query-parameters
/** Lists, combined without repeats. */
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
/** Fields a contact holds once: the kept contact's wins, another's fills in where it has none. */
const SINGLES = ["birthdays", "genders", "names"] as const;
/** Everything a merge reads: what it writes, the notes, and the sources an update carries back. */
const MERGE_FIELDS = [...LISTS, ...SINGLES, "biographies", "metadata"].join(
  ","
);

const entriesOf = (
  raw: Record<string, unknown>,
  field: string
): Record<string, unknown>[] => {
  const value = raw[field];
  return Array.isArray(value)
    ? value.flatMap((each) => {
        const entry = Schema.decodeUnknownOption(Raw)(each);
        return entry._tag === "Some" ? [entry.value] : [];
      })
    : [];
};

/**
 * What makes two entries the same one: a phone by Google's canonical form, so +44 7700 … and
 * 07700 … are one number; anything else by its fields without what Google adds on reading.
 */
const sameness = (field: string, entry: Record<string, unknown>) =>
  field === "phoneNumbers" && typeof entry.canonicalForm === "string"
    ? `phone:${entry.canonicalForm}`
    : JSON.stringify(
        Object.entries(entry)
          .filter(
            ([key]) =>
              key !== "metadata" &&
              !key.startsWith("formatted") &&
              key !== "canonicalForm"
          )
          .map(([key, value]) => [
            key,
            typeof value === "string" ? value.trim().toLowerCase() : value,
          ])
          .toSorted(([a], [b]) => String(a).localeCompare(String(b)))
      );

const withoutMetadata = (entry: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(entry).filter(([key]) => key !== "metadata")
  );

/** The same, still marked as the main one of its field when it was. */
const asMain = (entry: Parameters<typeof withoutMetadata>[0]) =>
  Predicate.hasProperty(entry.metadata, "sourcePrimary") &&
  entry.metadata.sourcePrimary === true
    ? { ...withoutMetadata(entry), metadata: { sourcePrimary: true } }
    : withoutMetadata(entry);

/**
 * The notes of every contact as one, each paragraph once, so merging again after a failed delete
 * does not repeat them. They stay HTML only when every note was.
 */
const notesOf = (all: readonly Record<string, unknown>[]) => {
  const notes = all.flatMap((each) => entriesOf(each, "biographies"));
  const paragraphs = [
    ...new Set(
      notes.flatMap((note) =>
        typeof note.value === "string"
          ? note.value
              .split(/\n{2,}/u)
              .map((part) => part.trim())
              .filter((part) => part !== "")
          : []
      )
    ),
  ];
  if (paragraphs.length === 0) {
    return [];
  }
  const html =
    notes.length > 0 && notes.every((note) => note.contentType === "TEXT_HTML");
  return [
    {
      contentType: html ? "TEXT_HTML" : "TEXT_PLAIN",
      value: paragraphs.join(html ? "<br><br>" : "\n\n"),
    },
  ];
};

/** The combined contact: the kept one's fields with the others' laid in. */
const combine = (
  kept: Record<string, unknown>,
  others: readonly Record<string, unknown>[]
) => {
  const all = [kept, ...others];
  const fields: Record<string, unknown> = {};
  for (const field of LISTS) {
    // The first of each kind wins, so the kept contact's own entries come first.
    const unique = new Map<string, Record<string, unknown>>();
    for (const [index, entry] of all.flatMap((each, at) =>
      entriesOf(each, field).map((one) => [at, one] as const)
    )) {
      const key = sameness(field, entry);
      if (!unique.has(key)) {
        // The kept contact's main one stays the main one; a field has at most one.
        unique.set(key, index === 0 ? asMain(entry) : withoutMetadata(entry));
      }
    }
    if (unique.size > 0) {
      fields[field] = [...unique.values()];
    }
  }
  for (const field of SINGLES) {
    const first = all
      .map((each) => entriesOf(each, field))
      .find((entries) => entries.length > 0);
    if (first !== undefined) {
      fields[field] = first.slice(0, 1).map(withoutMetadata);
    }
  }
  const notes = notesOf(all);
  if (notes.length > 0) {
    fields.biographies = notes;
  }
  return fields;
};

const readContact = (account: string | undefined, name: string) =>
  service
    .send({
      account,
      method: "GET",
      ...personAt(name),
      query: {
        personFields: MERGE_FIELDS,
        sources: "READ_SOURCE_TYPE_CONTACT",
      },
    })
    .pipe(service.as(Raw));

export const mergePeopleLive = implement(mergePeople, (input) =>
  Effect.gen(function* merge() {
    yield* requirePersonApproval(mergePeople);
    yield* takesAll(mergePeople, input);
    const log = yield* EvlogLogger;
    yield* stillCalled(input.account, input.resource_names, input.names);
    const [keep, ...rest] = input.resource_names;
    const read = yield* Effect.forEach(
      input.resource_names,
      (name) => readContact(input.account, name),
      { concurrency: 4 }
    );
    const [kept, ...others] = read;
    if (keep === undefined || kept === undefined) {
      return yield* Effect.die(
        new Error("a merge names at least two contacts")
      );
    }
    const fields = combine(kept, others);
    const mask = Object.keys(fields).toSorted();
    log.set({ people: { deleted: rest.length, fields: mask, merged: keep } });
    const merged =
      mask.length === 0
        ? yield* Effect.succeed(kept).pipe(service.as(GooglePerson))
        : yield* service
            .send({
              account: input.account,
              body: { ...kept, ...fields },
              method: "PATCH",
              ...personAt(keep, ":updateContact"),
              query: {
                personFields: DETAIL_FIELDS,
                updatePersonFields: mask.join(","),
              },
            })
            .pipe(service.as(GooglePerson), changedSince(keep));
    // The others are deleted only after the kept contact holds what they had, so a failure in
    // between leaves copies rather than losing anything. Google's delete takes no etag: a change
    // made to another contact between the read and the delete is lost with it.
    yield* service.send({
      account: input.account,
      body: { resourceNames: rest },
      method: "POST",
      path: "/v1/people:batchDeleteContacts",
    });
    return { deleted: rest, merged: detailsOf(merged) };
  })
);

export const describeMergePeopleLive = describing(
  describeMergePeople,
  mergeLine
);
