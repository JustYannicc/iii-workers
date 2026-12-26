// How the parts of a call read that Confluence takes as lists and objects: files, labels, and who
// is let in or taken off. Each gives nothing when a part is not what it knows, and then the call is
// refused: what nobody was shown is never sent.
import { createHash } from "node:crypto";

import { textAt, valueAt, whole } from "atlassian";
import type { LineOf, Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { ANYONE } from "./apart.ts";
import { numbers } from "./lists.ts";
import { groupsIn } from "./names/access.ts";

type Value = Schema.Json | undefined;

const isRecord = (value: Value): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** Whether `value` is an object with these fields and no other. */
export const hasOnly = (
  value: Value,
  fields: readonly string[]
): value is Schema.JsonObject =>
  isRecord(value) && Object.keys(value).every((key) => fields.includes(key));

/** Each of a list in words; undefined for an empty one, or when one of them cannot be said. */
const eachOf = (
  value: Value,
  said: (item: Schema.Json, at: number) => string | undefined
) => {
  const list: readonly Schema.Json[] = Array.isArray(value) ? value : [];
  const words = list.flatMap((item, at) => said(item, at) ?? []);
  return words.length === list.length && words.length > 0 ? words : undefined;
};

/** Enough of a file's fingerprint to tell it from another of the same name and size. */
const MARK_OF_A_FILE = 12;

/** The files of an upload: name, type, size, and a mark of what is in them, which no line can say. */
export const files: Show = (value) =>
  eachOf(value, (file) => {
    const name = textAt(file, "name");
    const base64 = textAt(file, "base64");
    const type = textAt(file, "content_type");
    if (
      !hasOnly(file, ["base64", "content_type", "name"]) ||
      name === undefined ||
      base64 === undefined ||
      type === undefined
    ) {
      return;
    }
    const mark = createHash("sha256").update(base64).digest("hex");
    return `${whole(name)} (${whole(type)}, ${Buffer.byteLength(base64, "base64")} bytes, content ${mark.slice(0, MARK_OF_A_FILE)})`;
  })?.join(", ");

/** Labels, each whole: one Confluence keeps for everyone by its name, any other with its kind. */
export const labels: Show = (value) =>
  eachOf(Array.isArray(value) ? value : [value], (label) => {
    const name = textAt(label, "name");
    const prefix = textAt(label, "prefix");
    if (
      !hasOnly(label, ["name", "prefix"]) ||
      name === undefined ||
      prefix === undefined
    ) {
      return;
    }
    return whole(prefix === "global" ? name : `${prefix}:${name}`);
  })?.join(", ");

/** A template's labels, which carry the number Confluence knows them by. */
export const templateLabels: Show = (value) => {
  if (Array.isArray(value) && value.length === 0) {
    return "without labels";
  }
  const said = eachOf(value, (label) => {
    const id = textAt(label, "id");
    const name = textAt(label, "name");
    return id !== undefined &&
      name !== undefined &&
      textAt(label, "label") === name &&
      textAt(label, "prefix") === "global" &&
      hasOnly(label, ["id", "label", "name", "prefix"])
      ? `${whole(name)} (${whole(id)})`
      : undefined;
  });
  return said === undefined ? undefined : `labelled ${said.join(", ")}`;
};

/** The fixed groups Confluence lets into a space as one, by their id there. */
const EVERYONE = new Map([
  ["all-licensed-users", "EVERYONE ON THE SITE"],
  ["all-product-admins", "all admins of Confluence"],
  ["anonymous-users", ANYONE],
  ["authenticated-users", "EVERYONE WHO SIGNS IN"],
  ["jsm-project-admins", "all Jira Service Management project admins"],
]);

/**
 * Somebody a call lets in or takes off; undefined for a kind or an id nobody could read. A person stands
 * there by name and the end of their id, since two people can share a name.
 */
export const whom = (
  {
    given,
    holder,
    names,
  }: Pick<LineOf<"groups">, "given" | "holder" | "names">,
  type: string | undefined,
  id: string | undefined
): string | undefined => {
  if (id === undefined || id === "") {
    return;
  }
  const kind = type?.toLowerCase();
  if (kind === "group") {
    const { [groupsIn(given).indexOf(id)]: name } = names("groups");
    return name === undefined ? undefined : `the group ${whole(name)}`;
  }
  if (kind === "user") {
    return holder(id);
  }
  return kind === "access_class" ? EVERYONE.get(id) : undefined;
};

/** What a line says of whoever may edit and gets the right to view instead. */
export const LOSES = "LOSES editing";
/** The same where only their own entry is sure to go, and something else may let them edit. */
export const BY_NAME = " by name";
const MAY = new Map([
  ["read", "view"],
  ["update", "edit"],
]);

/** How many lose the right to edit, where the line counts. */
const losing = (count: number, how = "") =>
  count === 0 ? "" : `, ${count} ${count === 1 ? LOSES : "LOSE editing"}${how}`;

/** Who may view or edit, each once; `had` says what somebody may do now, beside what they get. */
export const permissions =
  (
    had: (
      call: LineOf<string>,
      at: number,
      gets: string,
      isGroup: boolean
    ) => string
  ): Show =>
  (value, call) => {
    const seen = new Set<string>();
    let at = -1;
    return eachOf(value, (permission) => {
      const may = MAY.get(textAt(permission, "operation") ?? "");
      const many = {
        anyone: new Set<string>(),
        groups: 0,
        losing: 0,
        maybe: 0,
        people: 0,
      };
      const who = eachOf(valueAt(permission, "principals"), (principal) => {
        at += 1;
        const type = textAt(principal, "principalType");
        const id = textAt(principal, "principalId");
        const name = whom(call, type, id);
        const key = `${type} ${id}`;
        // Somebody has one right on such a list: Confluence would take the wider of two, and a line say both.
        if (
          name === undefined ||
          seen.has(key) ||
          !hasOnly(principal, ["principalId", "principalType"])
        ) {
          return;
        }
        seen.add(key);
        const isGroup = type?.toLowerCase() === "group";
        const could = had(call, at, may ?? "", isGroup);
        const loses = could.includes(LOSES);
        many.losing += loses && !could.includes(BY_NAME) ? 1 : 0;
        many.maybe += loses && could.includes(BY_NAME) ? 1 : 0;
        if (isGroup) {
          many.groups += 1;
        } else if (type?.toLowerCase() === "user" && name !== ANYONE) {
          many.people += 1;
        } else {
          many.anyone.add(name);
        }
        return `${name}${could}`;
      });
      const counted = `${numbers(many.people, many.groups, [...many.anyone])}${losing(many.losing)}${losing(many.maybe, `${BY_NAME}, may keep it another way`)}`;
      return may === undefined ||
        who === undefined ||
        !hasOnly(permission, ["operation", "principals"])
        ? undefined
        : `${may} for ${call.counted ? counted : who.join(", ")}`;
    })?.join("; ");
  };

/** That one entry gives or takes a right, and another may give the same: access in a space adds up. */
export const OTHERWISE = "What another entry gives stays";

/** Who gets which role in a space, or loses theirs. */
export const roles: Show = (value, call) => {
  const seen = new Set<string>();
  let given = -1;
  let forAll = -1;
  return eachOf(value, (assignment, at) => {
    const type = textAt(assignment, "principal", "principalType");
    const id = textAt(assignment, "principal", "principalId");
    const who = whom(call, type, id);
    const key = `${type} ${id}`;
    if (
      who === undefined ||
      seen.has(key) ||
      !hasOnly(assignment, ["principal", "roleId"]) ||
      !hasOnly(valueAt(assignment, "principal"), [
        "principalId",
        "principalType",
      ])
    ) {
      return;
    }
    seen.add(key);
    const now = whole(call.names("now")[at] ?? "");
    if (textAt(assignment, "roleId") === undefined) {
      return `${who} loses the role ${now}`;
    }
    given += 1;
    const role = whole(call.names("roles")[given] ?? "");
    if (type?.toUpperCase() === "ACCESS_CLASS") {
      forAll += 1;
      const can = whole(call.names("can")[forAll] ?? "");
      return `${who} gets the role ${role} instead of ${now}: ${can}`;
    }
    return `${who} gets the role ${role} instead of ${now}`;
  })?.join("; ");
};
