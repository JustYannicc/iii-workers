import { randomUUID } from "node:crypto";

import { Schema } from "effect";

import { DeniedError, requireValue } from "./error.ts";

export interface User {
  id: string;
  externalId: string;
  userName: string;
  active: boolean;
}
export interface Group {
  id: string;
  // Without one, the group is known by its current display name.
  externalId?: string;
  displayName: string;
  members: string[];
}
export interface Directory {
  users: User[];
  groups: Group[];
}
export interface Reply {
  status: number;
  body?: unknown;
  location?: string;
}

const userSchema = "urn:ietf:params:scim:schemas:core:2.0:User";
const groupSchema = "urn:ietf:params:scim:schemas:core:2.0:Group";
const message = "urn:ietf:params:scim:api:messages:2.0:";
const base = "/scim/v2";
const resourceRoute =
  /^\/scim\/v2\/(?<resource>Users|Groups)(?:\/(?<id>[a-f0-9-]+))?$/u;
export const text = Schema.String.check(
  Schema.isBetweenLength(1, 256),
  Schema.isPattern(/^[^\p{Cc}]+$/u)
);
const Members = Schema.Array(Schema.Struct({ value: text }));
const patchSchema = Schema.Struct({
  schemas: Schema.Array(Schema.String),
  Operations: Schema.NonEmptyArray(
    Schema.Struct({
      op: Schema.String,
      path: Schema.optionalKey(Schema.String),
      value: Schema.optionalKey(Schema.Json),
    })
  ),
});
const memberPath = /^members\[value\s+eq\s+"(?<member>[^"]+)"\]$/iu;
const filterPattern =
  /^(?<attribute>userName|displayName|externalId|id)\s+eq\s+(?<value>"(?:[^"\\]|\\.)*")$/iu;
const record = Schema.Record(Schema.String, Schema.Json);

const invalid = (): never => {
  throw new DeniedError(400, "invalidValue");
};
const field = (value: Schema.Json | undefined) =>
  Schema.is(text)(value) && value.trim() === value ? value : invalid();

// Attribute names ignore case in SCIM. Overlooking one that decides who or what
// this is, or whether a person is active, would do something else than was asked.
const misspelled = (input: Schema.JsonObject, name: string) =>
  Object.keys(input).some(
    (key) => key !== name && key.toLowerCase() === name.toLowerCase()
  );

const members = (value: Schema.Json | undefined) => {
  if (!Schema.is(Members)(value)) {
    return invalid();
  }
  return [...new Set(value.map((entry) => entry.value))];
};

const present = (item: User | Group) => {
  const user = "userName" in item;
  const location = `${base}/${user ? "Users" : "Groups"}/${item.id}`;
  return {
    ...(user
      ? item
      : {
          ...item,
          members: item.members.map((value) => ({ value, type: "User" })),
        }),
    schemas: [user ? userSchema : groupSchema],
    meta: { resourceType: user ? "User" : "Group", location },
  };
};
const parseFilter = (raw: string) => {
  try {
    return Schema.decodeUnknownSync(Schema.fromJsonString(text))(raw);
  } catch {
    throw new DeniedError(400, "invalidFilter");
  }
};
const list = (items: (User | Group)[], params: URLSearchParams): Reply => {
  const filter = params.get("filter");
  const start = Number(params.get("startIndex") ?? 1);
  const count = Number(params.get("count") ?? 100);
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(count) ||
    count < 0
  ) {
    return invalid();
  }
  const startIndex = Math.max(1, start);
  let found = items;
  if (filter !== null) {
    const match = requireValue(
      filterPattern.exec(filter),
      400,
      "invalidFilter"
    );
    const attribute = match.groups?.attribute?.toLowerCase();
    const value = parseFilter(requireValue(match.groups?.value));
    found = items.filter((item) => {
      if (attribute === "id") {
        return item.id === value;
      }
      if (attribute === "externalid") {
        return item.externalId === value;
      }
      if (attribute === "username" && "userName" in item) {
        return item.userName.toLowerCase() === value.toLowerCase();
      }
      const name =
        attribute === "displayname" && "displayName" in item
          ? item.displayName
          : undefined;
      return name?.toLowerCase() === value.toLowerCase();
    });
  }
  const resources = found
    .slice(startIndex - 1, startIndex - 1 + Math.min(count, 200))
    .map(present);
  return {
    status: 200,
    body: {
      schemas: [`${message}ListResponse`],
      totalResults: found.length,
      startIndex,
      itemsPerPage: resources.length,
      Resources: resources,
    },
  };
};

const patchMembers = (
  item: Group,
  op: string,
  value: Schema.Json | undefined
) => {
  if (op === "remove" && value === undefined) {
    item.members = [];
    return;
  }
  const ids = members(value);
  if (op === "replace") {
    item.members = ids;
  } else if (op === "add") {
    item.members = [...new Set([...item.members, ...ids])];
  } else {
    item.members = item.members.filter((id) => !ids.includes(id));
  }
};

const patchField = (
  item: User | Group,
  op: string,
  path: string,
  value: Schema.Json | undefined
) => {
  const key = path.toLowerCase();
  if ("members" in item) {
    const match = memberPath.exec(path);
    if (match && op === "remove") {
      item.members = item.members.filter((id) => id !== match.groups?.member);
      return;
    }
    if (key === "members") {
      patchMembers(item, op, value);
      return;
    }
    if (key === "displayname" && op !== "remove") {
      item.displayName = field(value);
      return;
    }
    // Some directories repeat the ID when they rename a group.
    if (key === "id" && op === "replace" && value === item.id) {
      return;
    }
  } else if (op !== "remove") {
    if (key === "active" && Schema.is(Schema.Boolean)(value)) {
      item.active = value;
      return;
    }
    if (key === "username") {
      item.userName = field(value);
      return;
    }
  }
  if (
    key === "externalid" &&
    op !== "remove" &&
    value !== undefined &&
    value === item.externalId
  ) {
    return;
  }
  throw new DeniedError(400, "mutability");
};

const patch = (item: User | Group, input: Schema.JsonObject) => {
  if (
    !Schema.is(patchSchema)(input) ||
    !input.schemas.includes(`${message}PatchOp`)
  ) {
    return invalid();
  }
  for (const operation of input.Operations) {
    const op = operation.op.toLowerCase();
    if (!["replace", "remove", "add"].includes(op)) {
      return invalid();
    }
    if (operation.path !== undefined) {
      patchField(item, op, operation.path, operation.value);
    } else if (Schema.is(record)(operation.value)) {
      for (const [key, value] of Object.entries(operation.value)) {
        patchField(item, op, key, value);
      }
    } else {
      return invalid();
    }
  }
};

// A replacement that names another resource was not meant for this one.
const misdirected = (input: Schema.JsonObject, id: string) =>
  misspelled(input, "id") || (input.id !== undefined && input.id !== id);

const replace = (
  user: boolean,
  old: User | Group | undefined,
  input: Schema.JsonObject
): User | Group => {
  const id = old?.id ?? randomUUID();
  if (
    !Schema.is(record)(input) ||
    !Array.isArray(input.schemas) ||
    !input.schemas.includes(user ? userSchema : groupSchema) ||
    misspelled(input, "externalId") ||
    (old && misdirected(input, id))
  ) {
    return invalid();
  }
  if (user) {
    // A replacement has to say whether the person is active. Assuming yes could
    // bring back somebody who left, and assuming no would end somebody's keys.
    if (
      !Schema.is(Schema.Boolean)(input.active) ||
      misspelled(input, "active")
    ) {
      return invalid();
    }
    return {
      id,
      // Okta documents a replacement without one, also to deactivate. Refusing
      // it would leave the person their access. A new person has to have one.
      externalId: field(
        input.externalId === undefined ? old?.externalId : input.externalId
      ),
      userName: field(input.userName),
      active: input.active,
    };
  }
  // A replacement has to name its members. Emptying the group instead would end
  // their keys, and keeping them could leave access that should have ended.
  if (old && input.members === undefined) {
    return invalid();
  }
  const group: Group = {
    id,
    displayName: field(input.displayName),
    members: members(input.members === undefined ? [] : input.members),
  };
  if (input.externalId !== undefined) {
    group.externalId = field(input.externalId);
  }
  return group;
};

const save = (directory: Directory, item: User | Group) => {
  if ("userName" in item) {
    if (
      directory.users.some(
        (other) =>
          other.id !== item.id &&
          (item.externalId === other.externalId ||
            item.userName.toLowerCase() === other.userName.toLowerCase())
      )
    ) {
      throw new DeniedError(409, "uniqueness");
    }
    directory.users = [
      ...directory.users.filter((other) => other.id !== item.id),
      item,
    ];
    return;
  }
  if (
    directory.groups.some(
      (other) =>
        other.id !== item.id &&
        ((item.externalId !== undefined &&
          item.externalId === other.externalId) ||
          item.displayName.toLowerCase() === other.displayName.toLowerCase())
    )
  ) {
    throw new DeniedError(409, "uniqueness");
  }
  const users = new Set(directory.users.map((user) => user.id));
  if (item.members.some((id) => !users.has(id))) {
    return invalid();
  }
  directory.groups = [
    ...directory.groups.filter((other) => other.id !== item.id),
    item,
  ];
};

const remove = (directory: Directory, old: User | Group) => {
  if ("userName" in old) {
    directory.users = directory.users.filter((item) => item.id !== old.id);
    for (const group of directory.groups) {
      group.members = group.members.filter((member) => member !== old.id);
    }
  } else {
    directory.groups = directory.groups.filter((item) => item.id !== old.id);
  }
};
// Each invocation runs against a transaction-local snapshot. A failed multi-op patch
// must leave both the directory and every credential unchanged.
export const scim = (
  directory: Directory,
  method: string,
  url: URL,
  input: Schema.JsonObject
) => {
  const match = requireValue(resourceRoute.exec(url.pathname), 404);
  const user = match.groups?.resource === "Users";
  const collection = user ? directory.users : directory.groups;
  const id = match.groups?.id;
  const old =
    id === undefined
      ? undefined
      : requireValue(
          collection.find((item) => item.id === id),
          404
        );
  if (method === "GET") {
    return {
      reply: old
        ? { status: 200, body: present(old) }
        : list(collection, url.searchParams),
    };
  }
  if (method === "DELETE" && old) {
    remove(directory, old);
    return { reply: { status: 204 }, target: old.id };
  }
  const create = method === "POST" && !old;
  if (!create && !(old && ["PATCH", "PUT"].includes(method))) {
    throw new DeniedError(405);
  }
  const item =
    method === "PATCH"
      ? structuredClone(requireValue(old))
      : replace(user, old, input);
  if (old && item.externalId !== old.externalId) {
    throw new DeniedError(400, "mutability");
  }
  if (method === "PATCH") {
    patch(item, input);
  }
  save(directory, item);
  const body = present(item);
  return {
    reply: { status: create ? 201 : 200, body, location: body.meta.location },
    target: item.id,
  };
};
