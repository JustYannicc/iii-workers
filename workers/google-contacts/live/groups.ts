// The fake's contact groups, copying other contacts, and the Workspace directory.
import type { Answer, Sent } from "signalbox-connect/testing";

import type { Book, Group } from "./book.ts";
import {
  masked,
  nextId,
  objectOf,
  ok,
  page,
  person,
  refused,
  textOf,
  words,
} from "./book.ts";

const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((each) => typeof each === "string") : [];

const groupOf = (group: Group, members: number) => ({
  etag: `g${group.version}`,
  formattedName: group.system
    ? group.name.replace(/^./u, (first) => first.toUpperCase())
    : group.name,
  groupType: group.system ? "SYSTEM_CONTACT_GROUP" : "USER_CONTACT_GROUP",
  memberCount: group.members.length,
  ...(members > 0
    ? { memberResourceNames: group.members.slice(0, members) }
    : {}),
  metadata: { updateTime: "2026-12-08T00:00:00Z" },
  name: group.name,
  resourceName: group.resourceName,
});

const listGroups = (book: Book, query: Readonly<Record<string, string>>) => {
  const { items, next } = page(book.groups, query, 30);
  return ok({
    contactGroups: items.map((each) => groupOf(each, 0)),
    nextPageToken: next,
    totalItems: book.groups.length,
  });
};

const createGroup = (book: Book, body: Record<string, unknown>) => {
  const name = textOf(objectOf(body.contactGroup).name);
  if (book.groups.some((each) => each.name === name)) {
    return refused(409, "Contact group name already exists.");
  }
  const group = {
    members: [],
    name,
    resourceName: `contactGroups/${nextId()}`,
    system: false,
    version: 1,
  };
  book.groups.push(group);
  return ok(groupOf(group, 0));
};

const modify = (book: Book, group: Group, body: Record<string, unknown>) => {
  const known = new Set(book.saved.map((each) => each.resourceName));
  const add = strings(body.resourceNamesToAdd);
  const remove = strings(body.resourceNamesToRemove);
  const notFound = [...add, ...remove].filter((each) => !known.has(each));
  group.members = [
    ...group.members.filter((each) => !remove.includes(each)),
    ...add.filter((each) => known.has(each) && !group.members.includes(each)),
  ];
  return ok(notFound.length === 0 ? {} : { notFoundResourceNames: notFound });
};

const rename = (group: Group, body: Record<string, unknown>) => {
  const sent = objectOf(body.contactGroup);
  if (sent.etag !== `g${group.version}`) {
    return refused(400, "Request contactGroup.etag is out of date.");
  }
  group.name = textOf(sent.name) || group.name;
  group.version += 1;
  return ok(groupOf(group, 0));
};

const remove = (
  book: Book,
  group: Group,
  query: Readonly<Record<string, string>>
) => {
  if (group.system) {
    return refused(400, "System contact groups cannot be deleted.");
  }
  if (query.deleteContacts === "true") {
    book.saved = book.saved.filter(
      (each) => !group.members.includes(each.resourceName)
    );
  }
  book.groups = book.groups.filter((each) => each !== group);
  return ok({});
};

const answerGroup = (
  book: Book,
  {
    body,
    method,
    query,
  }: Pick<Sent, "method"> & {
    body: Record<string, unknown>;
    query: Readonly<Record<string, string>>;
  },
  name: string,
  members: boolean
): Answer | undefined => {
  const group = book.groups.find((each) => each.resourceName === name);
  if (group === undefined) {
    return refused(404, "Contact group not found.");
  }
  if (members) {
    return method === "POST" ? modify(book, group, body) : undefined;
  }
  const byMethod: Record<string, () => Answer> = {
    DELETE: () => remove(book, group, query),
    GET: () => ok(groupOf(group, Number(query.maxMembers ?? 0))),
    PUT: () => rename(group, body),
  };
  return byMethod[method]?.();
};

const copy = (book: Book, name: string, body: Record<string, unknown>) => {
  const other = book.other.find((each) => each.resourceName === name);
  if (other === undefined) {
    return refused(404, "Requested entity was not found.");
  }
  const fields = textOf(body.copyMask).split(",");
  const saved = person(
    `people/c${nextId()}`,
    Object.fromEntries(
      Object.entries(other.fields).filter(([field]) => fields.includes(field))
    )
  );
  book.saved.push(saved);
  return ok(masked(saved, textOf(body.readMask)));
};

const directory = (book: Book, query: Readonly<Record<string, string>>) => {
  if (query.sources === undefined) {
    return refused(400, "Request must specify sources.");
  }
  const wanted = (query.query ?? "").toLowerCase();
  const matching =
    query.sources === "DIRECTORY_SOURCE_TYPE_DOMAIN_PROFILE"
      ? book.directory.filter(
          (each) =>
            wanted === "" ||
            words(each, true).some((word) => word.startsWith(wanted))
        )
      : [];
  const { items, next } = page(matching, query, 100);
  return ok({
    nextPageToken: next,
    people: items.map((each) => masked(each, query.readMask ?? "")),
    totalSize: matching.length,
  });
};

export const answerGroups = (
  book: Book,
  { body: sent, method, path, query = {} }: Sent
): Answer | undefined => {
  const body = objectOf(sent);
  const route = `${method} ${path}`;
  if (route === "GET /v1/contactGroups") {
    return listGroups(book, query);
  }
  if (route === "POST /v1/contactGroups") {
    return createGroup(book, body);
  }
  if (
    route === "GET /v1/people:searchDirectoryPeople" ||
    route === "GET /v1/people:listDirectoryPeople"
  ) {
    return directory(book, query);
  }
  const group =
    /^\/v1\/(?<name>contactGroups\/[A-Za-z0-9_-]+)(?<members>\/members:modify)?$/u.exec(
      path
    )?.groups;
  if (group?.name !== undefined) {
    return answerGroup(
      book,
      { body, method, query },
      group.name,
      group.members !== undefined
    );
  }
  const other =
    /^\/v1\/(?<name>otherContacts\/c[A-Za-z0-9_-]+):copyOtherContactToMyContactsGroup$/u.exec(
      path
    )?.groups?.name;
  return method === "POST" && other !== undefined
    ? copy(book, other, body)
    : undefined;
};
