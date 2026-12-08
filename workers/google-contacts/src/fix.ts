// Merge & fix: duplicates found from the saved contacts' email addresses, phone numbers and names,
// and a merge done as Google Contacts does it, with the API's own reads, one update and one delete.
import { Effect, Schema } from "effect";
import { EvlogLogger, implement } from "iii-effect";

import { changedSince } from "./changes.ts";
import { findDuplicates, mergePeople } from "./contracts/fix.ts";
import { personPath } from "./people.ts";
import { DETAIL_FIELDS, detailsOf, GooglePerson, Text } from "./person.ts";
import { service } from "./service.ts";

const Raw = Schema.Record(Schema.String, Schema.Unknown);

// https://developers.google.com/people/api/rest/v1/people.connections/list#response-body
const Page = Schema.Struct({
  connections: Schema.optionalKey(Schema.Array(GooglePerson)),
  nextPageToken: Text,
});

/** Every saved contact's names, emails and phones, page by page, up to `most`. */
const readAll = (account: string | undefined, most: number) =>
  Effect.gen(function* readEveryone() {
    const people: GooglePerson[] = [];
    let token: string | undefined;
    do {
      const page = yield* service
        .send({
          account,
          method: "GET",
          path: "/v1/people/me/connections",
          query: {
            pageSize: Math.min(1000, most - people.length),
            pageToken: token,
            personFields: "names,emailAddresses,phoneNumbers",
          },
        })
        .pipe(service.as(Page));
      people.push(...(page.connections ?? []));
      token = page.nextPageToken;
    } while (token !== undefined && people.length < most);
    return { complete: token === undefined, people };
  });

type Because = "email" | "phone" | "name";

/** What makes two contacts look like one person, each as a comparable key. */
const keysOf = (person: GooglePerson): [Because, string][] => [
  ...(person.emailAddresses ?? []).flatMap((each): [Because, string][] =>
    each.value === undefined ? [] : [["email", each.value.trim().toLowerCase()]]
  ),
  // The last nine digits, so +41 79 123 45 67 and 079 123 45 67 match.
  ...(person.phoneNumbers ?? []).flatMap((each): [Because, string][] => {
    const digits = (each.value ?? "").replaceAll(/\D/gu, "");
    return digits.length < 7 ? [] : [["phone", digits.slice(-9)]];
  }),
  ...(person.names ?? []).flatMap((each): [Because, string][] => {
    const name = (each.displayName ?? "")
      .trim()
      .toLowerCase()
      .replaceAll(/\s+/gu, " ");
    return name.length < 3 ? [] : [["name", name]];
  }),
];

/** Contacts sharing any key, as groups of two or more, with what joined them. */
const groupsOf = (people: readonly GooglePerson[]) => {
  const parent = people.map((_, index) => index);
  const root = (index: number): number => {
    const up = parent[index] ?? index;
    return up === index ? index : root(up);
  };
  const seen = new Map<string, number>();
  const joined = new Map<number, Set<Because>>();
  for (const [index, person] of people.entries()) {
    for (const [because, key] of keysOf(person)) {
      const other = seen.get(`${because}:${key}`);
      if (other === undefined) {
        seen.set(`${because}:${key}`, index);
      } else if (other === index) {
        // The same contact twice, such as one number under two labels: not a duplicate.
      } else if (root(other) === root(index)) {
        joined.set(
          root(index),
          new Set([...(joined.get(root(index)) ?? []), because])
        );
      } else {
        const [kept, gone] = [root(other), root(index)];
        parent[gone] = kept;
        joined.set(
          kept,
          new Set([
            ...(joined.get(kept) ?? []),
            ...(joined.get(gone) ?? []),
            because,
          ])
        );
      }
    }
  }
  const members = Map.groupBy(people.keys(), root);
  return [...members].flatMap(([top, indexes]) => {
    const group = indexes.flatMap((index) => {
      const person = people[index];
      return person === undefined ? [] : [person];
    });
    return group.length < 2
      ? []
      : [
          {
            because: [...(joined.get(top) ?? [])].toSorted(),
            names: group.map((each) => each.names?.[0]?.displayName ?? null),
            resource_names: group.map((each) => each.resourceName),
          },
        ];
  });
};

export const findDuplicatesLive = implement(findDuplicates, (input) =>
  Effect.gen(function* duplicates() {
    const log = yield* EvlogLogger;
    const { complete, people } = yield* readAll(
      input.account,
      input.most_contacts ?? 10_000
    );
    const groups = groupsOf(people);
    log.set({
      duplicates: { complete, groups: groups.length, read: people.length },
    });
    return { complete, groups, read: people.length };
  })
);

/** The lists a merge combines without repeats, and the fields the kept contact wins. */
const LISTS = [
  "addresses",
  "emailAddresses",
  "events",
  "imClients",
  "memberships",
  "nicknames",
  "organizations",
  "phoneNumbers",
  "relations",
  "sipAddresses",
  "urls",
  "userDefined",
] as const;
const SINGLES = ["birthdays", "fileAses", "names"] as const;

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

/** An entry without what Google adds on reading, so the same email from two contacts is one. */
const sameness = (entry: Record<string, unknown>) =>
  JSON.stringify(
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

/** The combined contact: the kept one's fields with the others' laid in, and the fields set. */
const combine = (
  kept: Record<string, unknown>,
  others: readonly Record<string, unknown>[]
) => {
  const all = [kept, ...others];
  const fields: Record<string, unknown> = {};
  for (const field of LISTS) {
    // The first of each kind wins, so the kept contact's own entries come first.
    const unique = new Map<string, Record<string, unknown>>();
    for (const entry of all.flatMap((each) => entriesOf(each, field))) {
      const key = sameness(entry);
      if (!unique.has(key)) {
        unique.set(key, withoutMetadata(entry));
      }
    }
    const merged = [...unique.values()];
    if (merged.length > 0) {
      fields[field] = merged;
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
  const notes = [
    ...new Set(
      all
        .flatMap((each) => entriesOf(each, "biographies"))
        .flatMap((entry) =>
          typeof entry.value === "string" && entry.value.trim() !== ""
            ? [entry.value.trim()]
            : []
        )
    ),
  ];
  if (notes.length > 0) {
    fields.biographies = [
      { contentType: "TEXT_PLAIN", value: notes.join("\n\n") },
    ];
  }
  return fields;
};

const readContact = (account: string | undefined, name: string) =>
  service
    .send({
      account,
      method: "GET",
      path: personPath(name),
      query: {
        personFields: DETAIL_FIELDS,
        sources: "READ_SOURCE_TYPE_CONTACT",
      },
    })
    .pipe(service.as(Raw));

export const mergePeopleLive = implement(mergePeople, (input) =>
  Effect.gen(function* merge() {
    const log = yield* EvlogLogger;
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
              path: personPath(keep, ":updateContact"),
              query: {
                personFields: DETAIL_FIELDS,
                updatePersonFields: mask.join(","),
              },
            })
            .pipe(service.as(GooglePerson), changedSince(keep));
    // Deleted only after the kept contact holds everything, so a failure here leaves copies, never a loss.
    yield* service.send({
      account: input.account,
      body: { resourceNames: rest },
      method: "POST",
      path: "/v1/people:batchDeleteContacts",
    });
    return { deleted: rest, merged: detailsOf(merged) };
  })
);
