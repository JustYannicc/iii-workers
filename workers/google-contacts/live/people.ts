// The fake's saved and other contacts: search (with Google's warm-up), list, get, and every
// change, as the People API answers them.
import type { Answer, Sent } from "connect/testing";

import type { Book, Person } from "./book.ts";
import {
  etagOf,
  masked,
  nextId,
  objectOf,
  ok,
  page,
  person,
  refused,
  textOf,
  tick,
  words,
} from "./book.ts";

interface Asked {
  readonly account: string;
  readonly book: Book;
  readonly body: Record<string, unknown>;
  readonly query: Readonly<Record<string, string>>;
}

const warmed = new Set<string>();

/** The CONTACT source etag a change carries in its metadata. */
const sentEtag = (body: Record<string, unknown>) => {
  const { sources } = objectOf(body.metadata);
  const contact = Array.isArray(sources)
    ? sources.map(objectOf).find((each) => each.type === "CONTACT")
    : undefined;
  return textOf(contact?.etag);
};

const searchIn =
  (source: "contacts" | "other", allowed: string[]) =>
  ({ account, book, query }: Asked): Answer => {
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
    const people = source === "contacts" ? book.saved : book.other;
    const found = people
      .filter((each) =>
        words(each, source === "contacts").some((word) =>
          word.startsWith(wanted)
        )
      )
      .slice(0, Math.min(Number(query.pageSize ?? 10) || 10, 30))
      .map((each) => ({ person: masked(each, mask) }));
    return ok(found.length === 0 ? {} : { results: found });
  };

const sortName = (each: Person, first: boolean) => {
  const { names } = each.fields;
  const parts = textOf(
    Array.isArray(names) ? objectOf(names[0]).displayName : ""
  ).split(" ");
  return (first ? parts[0] : parts.at(-1)) ?? "";
};

const connections = ({ book, query }: Asked): Answer => {
  const order = query.sortOrder ?? "LAST_MODIFIED_ASCENDING";
  const byName = order === "FIRST_NAME_ASCENDING";
  const sorted = book.saved.toSorted((a, b) =>
    order.startsWith("LAST_MODIFIED")
      ? (order.endsWith("DESCENDING") ? -1 : 1) * (a.updated - b.updated)
      : sortName(a, byName).localeCompare(sortName(b, byName))
  );
  const { items, next } = page(sorted, query, 100);
  return ok({
    connections: items.map((each) => masked(each, query.personFields ?? "")),
    nextPageToken: next,
    totalItems: sorted.length,
  });
};

const otherContacts = ({ book, query }: Asked): Answer => {
  const { items, next } = page(book.other, query, 100);
  return ok({
    nextPageToken: next,
    otherContacts: items.map((each) => masked(each, query.readMask ?? "")),
    totalSize: book.other.length,
  });
};

/** A change to one saved contact, refused like Google's when its etag is old. */
const change = (
  book: Book,
  name: string,
  body: Record<string, unknown>,
  mask: string
): Person | Answer => {
  const found = book.saved.find((each) => each.resourceName === name);
  if (found === undefined) {
    return refused(404, "Requested entity was not found.");
  }
  if (sentEtag(body) !== etagOf(found)) {
    return refused(
      400,
      "Request person.etag is different than the current person.etag."
    );
  }
  const changed = person(name, {
    ...found.fields,
    ...Object.fromEntries(
      mask.split(",").map((field) => [field, body[field] ?? []])
    ),
  });
  changed.version = found.version + 1;
  book.saved = book.saved.map((each) =>
    each.resourceName === name ? changed : each
  );
  return changed;
};

const create = ({ book, body, query }: Asked): Answer => {
  const created = person(`people/c${nextId()}`, body);
  book.saved.push(created);
  return ok(masked(created, query.personFields ?? ""));
};

const createMany = ({ book, body }: Asked): Answer => {
  const contacts = Array.isArray(body.contacts)
    ? body.contacts.map(objectOf)
    : [];
  const created = contacts.map((each) =>
    person(`people/c${nextId()}`, objectOf(each.contactPerson))
  );
  book.saved.push(...created);
  return ok({
    createdPeople: created.map((each) => ({
      httpStatusCode: 200,
      person: masked(each, textOf(body.readMask)),
    })),
  });
};

const updateMany = ({ book, body }: Asked): Answer => {
  const updateResult: Record<string, unknown> = {};
  for (const [name, contact] of Object.entries(objectOf(body.contacts))) {
    const changed = change(
      book,
      name,
      objectOf(contact),
      textOf(body.updateMask)
    );
    if ("status" in changed) {
      return changed;
    }
    updateResult[name] = {
      httpStatusCode: 200,
      person: masked(changed, textOf(body.readMask)),
    };
  }
  return ok({ updateResult });
};

/** Google's answer for each name, found or not. */
const getMany = ({ book, query }: Asked, names: readonly string[]): Answer =>
  ok({
    responses: names.map((name) => {
      const found = book.saved.find((each) => each.resourceName === name);
      return {
        requestedResourceName: name,
        ...(found === undefined
          ? { status: { code: 5 } }
          : { person: masked(found, query.personFields ?? "") }),
      };
    }),
  });

const deleteMany = ({ book, body }: Asked): Answer => {
  const names = Array.isArray(body.resourceNames) ? body.resourceNames : [];
  book.saved = book.saved.filter((each) => !names.includes(each.resourceName));
  return ok({});
};

const ROUTES: Record<string, (asked: Asked) => Answer> = {
  "GET /v1/otherContacts": otherContacts,
  "GET /v1/otherContacts:search": searchIn("other", [
    "names",
    "emailAddresses",
    "phoneNumbers",
    "metadata",
  ]),
  "GET /v1/people/me/connections": connections,
  "GET /v1/people:searchContacts": searchIn("contacts", [
    "names",
    "emailAddresses",
    "phoneNumbers",
    "organizations",
    "photos",
  ]),
  "POST /v1/people:batchCreateContacts": createMany,
  "POST /v1/people:batchDeleteContacts": deleteMany,
  "POST /v1/people:batchUpdateContacts": updateMany,
  "POST /v1/people:createContact": create,
};

/** One person by name: read, change, delete, or its photo. */
const answerOne = (
  { book, body, query }: Asked,
  method: string,
  name: string,
  verb: string | undefined
): Answer | undefined => {
  const fields = query.personFields ?? "";
  if (method === "PATCH" && verb === ":updateContact") {
    const changed = change(book, name, body, query.updatePersonFields ?? "");
    return "status" in changed ? changed : ok(masked(changed, fields));
  }
  const found = [...book.saved, ...book.directory].find(
    (each) => each.resourceName === name
  );
  if (found === undefined) {
    return refused(404, "Requested entity was not found.");
  }
  if (method === "GET" && verb === undefined) {
    return ok(masked(found, fields));
  }
  if (method === "DELETE" && verb === ":deleteContact") {
    book.saved = book.saved.filter((each) => each !== found);
    return ok({});
  }
  if (verb === ":updateContactPhoto" || verb === ":deleteContactPhoto") {
    found.fields.photos =
      method === "PATCH"
        ? [{ url: `https://example.com/photos/${nextId()}-${tick()}.png` }]
        : [{ default: true, url: "https://example.com/photos/default.png" }];
    found.version += 1;
    return ok({ person: masked(found, textOf(body.personFields) || fields) });
  }
  return undefined;
};

export const answerPeople = (
  book: Book,
  { account, body, method, path, query = {} }: Sent & { account: string }
): Answer | undefined => {
  const asked = { account, body: objectOf(body), book, query };
  // The names stand in the path's own query, repeated.
  const [bare, own = ""] = path.split("?");
  if (method === "GET" && bare === "/v1/people:batchGet") {
    return getMany(asked, new URLSearchParams(own).getAll("resourceNames"));
  }
  const route = ROUTES[`${method} ${path}`];
  if (route !== undefined) {
    return route(asked);
  }
  const one = /^\/v1\/(?<name>people\/[A-Za-z0-9_-]+)(?<verb>:\w+)?$/u.exec(
    path
  )?.groups;
  return one?.name === undefined
    ? undefined
    : answerOne(asked, method, one.name, one.verb);
};
