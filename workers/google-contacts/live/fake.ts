// A fake of the People API for the local proof (packages/google-suite/live/stand-in.ts): a few
// made-up people per account, in memory, answered in the shapes Google documents
// (https://developers.google.com/people/api/rest). Like Google, a search before the account's
// warm-up answers nothing.
import type { Fake } from "../../../packages/google-suite/live/fake.ts";

interface Person {
  readonly resourceName: string;
  readonly names: { displayName: string; metadata: { primary: boolean } }[];
  readonly emailAddresses?: { value: string; type?: string }[];
  readonly phoneNumbers?: { value: string; type?: string }[];
  readonly organizations?: { name: string; title?: string }[];
  readonly photos?: { url: string; default?: boolean }[];
  readonly addresses?: { formattedValue: string; city: string; type: string }[];
  readonly birthdays?: {
    date: { year?: number; month: number; day: number };
  }[];
  readonly biographies?: { value: string; contentType: string }[];
  readonly updated: number;
}

const name = (displayName: string) => [
  { displayName, metadata: { primary: true } },
];

const PEOPLE: Record<string, { saved: Person[]; other: Person[] }> = {
  personal: {
    other: [
      {
        emailAddresses: [{ value: "grace@example.com" }],
        names: name("Grace Hopper"),
        resourceName: "otherContacts/c9001",
        updated: 1,
      },
    ],
    saved: [
      {
        addresses: [
          {
            city: "London",
            formattedValue: "1 Example Row, London",
            type: "home",
          },
        ],
        biographies: [{ contentType: "TEXT_PLAIN", value: "Met at the demo." }],
        birthdays: [{ date: { day: 10, month: 12, year: 1815 } }],
        emailAddresses: [{ type: "home", value: "ada@example.com" }],
        names: name("Ada Lovelace"),
        organizations: [{ name: "Analytical Engines", title: "Programmer" }],
        phoneNumbers: [{ type: "mobile", value: "+1 555 0100" }],
        photos: [{ url: "https://example.com/photos/ada.png" }],
        resourceName: "people/c1001",
        updated: 3,
      },
      {
        emailAddresses: [{ value: "alan@example.com" }],
        names: name("Alan Turing"),
        resourceName: "people/c1002",
        updated: 2,
      },
    ],
  },
  work: {
    other: [],
    saved: [
      {
        emailAddresses: [{ type: "work", value: "ada.byron@example.com" }],
        names: name("Ada Byron"),
        organizations: [{ name: "Example Works" }],
        photos: [
          { default: true, url: "https://example.com/photos/default.png" },
        ],
        resourceName: "people/c2001",
        updated: 1,
      },
    ],
  },
};

const warmed = new Set<string>();

const words = (person: Person, organizations: boolean) =>
  [
    ...person.names.map((each) => each.displayName),
    ...(person.emailAddresses ?? []).map((each) => each.value),
    ...(person.phoneNumbers ?? []).map((each) => each.value),
    ...(organizations ? (person.organizations ?? []) : []).map(
      (each) => each.name
    ),
  ].flatMap((text) => text.toLowerCase().split(/[\s@.]+/u));

// Only the fields the mask names, as Google answers.
const masked = (person: Person, mask: string) =>
  Object.fromEntries(
    Object.entries(person).filter(
      ([field]) => field === "resourceName" || mask.split(",").includes(field)
    )
  );

const ok = (body: unknown) => ({ body, status: 200 });
const refused = (status: number, message: string) => ({
  body: { error: { code: status, message } },
  status,
});

const fake: Fake = {
  answer: ({ account, method, path, query = {} }) => {
    const book = PEOPLE[account] ?? { other: [], saved: [] };
    if (method !== "GET") {
      return refused(
        405,
        `The fake only reads; ${method} ${path} is not here.`
      );
    }
    const search = (
      source: string,
      people: Person[],
      allowed: string[],
      organizations: boolean
    ) => {
      const mask = query.readMask ?? "";
      if (
        mask === "" ||
        mask.split(",").some((each) => !allowed.includes(each))
      ) {
        return refused(400, `Invalid readMask for ${source}.`);
      }
      const key = `${account}:${source}`;
      if (query.query === "") {
        warmed.add(key);
        return ok({});
      }
      if (!warmed.has(key)) {
        return ok({});
      }
      const wanted = (query.query ?? "").toLowerCase();
      const found = people
        .filter((person) =>
          words(person, organizations).some((word) => word.startsWith(wanted))
        )
        .slice(0, Math.min(Number(query.pageSize ?? 10) || 10, 30))
        .map((person) => ({ person: masked(person, mask) }));
      return ok(found.length === 0 ? {} : { results: found });
    };
    if (path === "/v1/people:searchContacts") {
      return search(
        "contacts",
        book.saved,
        ["names", "emailAddresses", "phoneNumbers", "organizations", "photos"],
        true
      );
    }
    if (path === "/v1/otherContacts:search") {
      return search(
        "other",
        book.other,
        ["names", "emailAddresses", "phoneNumbers", "metadata"],
        false
      );
    }
    if (path === "/v1/people/me/connections") {
      const size = Number(query.pageSize ?? 100) || 100;
      const start = Number(query.pageToken ?? 0);
      const order = query.sortOrder ?? "LAST_MODIFIED_ASCENDING";
      const sorted = book.saved.toSorted((a, b) => {
        if (
          order === "FIRST_NAME_ASCENDING" ||
          order === "LAST_NAME_ASCENDING"
        ) {
          const part = (person: Person) => {
            const parts = (person.names[0]?.displayName ?? "").split(" ");
            return (
              (order === "FIRST_NAME_ASCENDING" ? parts[0] : parts.at(-1)) ?? ""
            );
          };
          return part(a).localeCompare(part(b));
        }
        return order === "LAST_MODIFIED_DESCENDING"
          ? b.updated - a.updated
          : a.updated - b.updated;
      });
      const page = sorted.slice(start, start + size);
      return ok({
        ...(page.length === 0
          ? {}
          : {
              connections: page.map((person) =>
                masked(person, query.personFields ?? "")
              ),
            }),
        ...(start + size < sorted.length
          ? { nextPageToken: String(start + size) }
          : {}),
        totalItems: sorted.length,
        totalPeople: sorted.length,
      });
    }
    const id = /^\/v1\/people\/(?<id>c[A-Za-z0-9_-]+)$/u.exec(path)?.groups?.id;
    if (id !== undefined) {
      const person = book.saved.find(
        (each) => each.resourceName === `people/${id}`
      );
      return person === undefined
        ? refused(404, "Requested entity was not found.")
        : ok(masked(person, query.personFields ?? ""));
    }
    return refused(404, `The fake has no route for GET ${path}.`);
  },
  service: "google-contacts",
};

export default fake;
