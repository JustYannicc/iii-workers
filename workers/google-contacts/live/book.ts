// The fake's address books: made-up people per account, in memory, and helpers that answer as the
// People API does (https://developers.google.com/people/api/rest).
import type { Answer } from "signalbox-connect/testing";

/** A person the fake keeps: Google's fields as written, and its version for etags. */
export interface Person {
  readonly resourceName: string;
  version: number;
  updated: number;
  fields: Record<string, unknown>;
}

export interface Group {
  readonly resourceName: string;
  name: string;
  readonly system: boolean;
  version: number;
  members: string[];
}

export interface Book {
  saved: Person[];
  readonly other: Person[];
  readonly directory: Person[];
  groups: Group[];
}

let clock = 10;
/** A moment later than the last change, for sorting by change time. */
export const tick = () => {
  clock += 1;
  return clock;
};
let ids = 5000;
export const nextId = () => {
  ids += 1;
  return String(ids);
};

const displayed = (fields: Record<string, unknown>) => {
  const { names } = fields;
  if (!Array.isArray(names)) {
    return fields;
  }
  return {
    ...fields,
    names: names.map((each: Record<string, unknown>) => ({
      displayName: [each.givenName, each.middleName, each.familyName]
        .filter((part) => typeof part === "string")
        .join(" "),
      ...each,
      metadata: { primary: true },
    })),
  };
};

/** A person as Google stores it after a write: names get a displayName, like Google's own. */
export const person = (
  resourceName: string,
  fields: Record<string, unknown>
): Person => ({
  fields: displayed(fields),
  resourceName,
  updated: tick(),
  version: 1,
});

const sample = (displayName: string, more: Record<string, unknown> = {}) => ({
  names: [{ displayName, metadata: { primary: true } }],
  ...more,
});

export const BOOKS: Record<string, Book> = {
  personal: {
    directory: [],
    groups: [
      {
        members: ["people/c1001", "people/c1002"],
        name: "myContacts",
        resourceName: "contactGroups/myContacts",
        system: true,
        version: 1,
      },
      {
        members: [],
        name: "starred",
        resourceName: "contactGroups/starred",
        system: true,
        version: 1,
      },
      {
        members: ["people/c1001"],
        name: "Friends",
        resourceName: "contactGroups/f1",
        system: false,
        version: 1,
      },
    ],
    other: [
      person(
        "otherContacts/c9001",
        sample("Grace Hopper", {
          emailAddresses: [{ value: "grace@example.com" }],
        })
      ),
    ],
    saved: [
      person(
        "people/c1001",
        sample("Ada Lovelace", {
          addresses: [
            {
              city: "Exampleton",
              formattedValue: "1 Example Row",
              type: "home",
            },
          ],
          biographies: [
            { contentType: "TEXT_PLAIN", value: "Met at the demo." },
          ],
          birthdays: [{ date: { day: 10, month: 12, year: 1815 } }],
          emailAddresses: [{ type: "home", value: "ada@example.com" }],
          organizations: [{ name: "Analytical Engines", title: "Programmer" }],
          phoneNumbers: [{ type: "mobile", value: "+1 555 0100" }],
          photos: [{ url: "https://example.com/photos/ada.png" }],
        })
      ),
      person(
        "people/c1002",
        sample("Alan Turing", {
          emailAddresses: [{ value: "alan@example.com" }],
        })
      ),
    ],
  },
  work: {
    directory: [
      person(
        "people/7001",
        sample("Edsger Example", {
          emailAddresses: [{ value: "edsger@example.com" }],
          organizations: [{ name: "Example Works", title: "Engineer" }],
        })
      ),
    ],
    groups: [
      {
        members: ["people/c2001"],
        name: "myContacts",
        resourceName: "contactGroups/myContacts",
        system: true,
        version: 1,
      },
    ],
    other: [],
    saved: [
      person(
        "people/c2001",
        sample("Ada Byron", {
          emailAddresses: [{ type: "work", value: "ada.byron@example.com" }],
          organizations: [{ name: "Example Works" }],
          photos: [
            { default: true, url: "https://example.com/photos/default.png" },
          ],
        })
      ),
    ],
  },
};

/** A saved contact's etag: its version, as its CONTACT source carries it. */
export const etagOf = (each: Person) => `e${each.version}`;

/** Only the fields the mask names, as Google answers; metadata carries a saved contact's etag. */
export const masked = (each: Person, mask: string) => {
  const wanted = mask.split(",");
  return {
    ...Object.fromEntries(
      Object.entries(each.fields).filter(([field]) => wanted.includes(field))
    ),
    etag: `%${etagOf(each)}`,
    ...(wanted.includes("metadata") && each.resourceName.startsWith("people/c")
      ? {
          metadata: {
            sources: [
              {
                etag: etagOf(each),
                id: each.resourceName.slice("people/c".length),
                type: "CONTACT",
              },
            ],
          },
        }
      : {}),
    resourceName: each.resourceName,
  };
};

/** The words a prefix search matches. */
export const words = (each: Person, organizations: boolean) => {
  const texts = (field: string, key: string) => {
    const entries = each.fields[field];
    return Array.isArray(entries)
      ? entries.flatMap((entry: Record<string, unknown>) =>
          typeof entry[key] === "string" ? [entry[key]] : []
        )
      : [];
  };
  return [
    ...texts("names", "displayName"),
    ...texts("emailAddresses", "value"),
    ...texts("phoneNumbers", "value"),
    ...(organizations ? texts("organizations", "name") : []),
  ].flatMap((text) => text.toLowerCase().split(/[\s@.]+/u));
};

/** A JSON object, or an empty one for anything else. */
export const objectOf = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};

/** A string, or "" for anything else. */
export const textOf = (value: unknown) =>
  typeof value === "string" ? value : "";

/** A 200 answer as JSON, without the fields left undefined (Google omits them). */
export const ok = (body: Record<string, unknown>): Answer => ({
  body: Object.fromEntries(
    Object.entries(body).filter(([, value]) => value !== undefined)
  ),
  status: 200,
});
export const refused = (status: number, message: string): Answer => ({
  body: { error: { code: status, message } },
  status,
});

/** A page of `items` from the offset in `pageToken`, with the next token when there is more. */
export const page = <A>(
  items: readonly A[],
  query: Readonly<Record<string, string>>,
  fallback: number
) => {
  const size = Number(query.pageSize ?? fallback) || fallback;
  const start = Number(query.pageToken ?? 0);
  return {
    items: items.slice(start, start + size),
    next: start + size < items.length ? String(start + size) : undefined,
  };
};
