// How the fields of a new request show in the line a person reads: each by its name and its value,
// a custom field by the name the call carries, a value given by its id by what it is called, with
// the id beside it. What has no words refuses the call, and so does an id given as if it were a
// text.
import { cut, quoted, richText, valueAt, whole } from "atlassian";
import type { Given, LineOf, Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";
import type { Whole } from "person-approval/line";

import { after, every, isList, isRecord } from "./parts.ts";

const CUSTOM = /^customfield_\d+$/u;
const CUSTOM_ID = "customfield_";
const FIELD = /^[A-Za-z][\w-]*$/u;
/** Whether `field` can be one of Jira's own: a custom field written in another way is none. */
const isOwn = (field: string) =>
  FIELD.test(field) && !field.toLowerCase().startsWith(CUSTOM_ID);
/** Jira's field for files, which takes the ids of uploaded ones. */
const FILES = "attachment";

type Value = Schema.Json | undefined;

export const customFieldsIn = (fields: Value): readonly string[] =>
  isRecord(fields) ? Object.keys(fields).filter((id) => CUSTOM.test(id)) : [];

/** The one field of `value` and what it holds; undefined when it has none or more. */
const onlyFieldOf = (value: Schema.Json) => {
  const [first, ...more] = isRecord(value) ? Object.entries(value) : [];
  return more.length === 0 ? first : undefined;
};

/** One value, and what is chosen below it: Atlassian's `child` of a cascading select. */
const withChild = (value: Schema.Json): readonly Schema.Json[] => {
  if (!isRecord(value) || value.child === undefined) {
    return [value];
  }
  const { child, ...parent } = value;
  return [parent, child];
};

/** The id `value` stands for: `{ id: "2" }`. */
const idIn = (value: Schema.Json) => {
  const [name, held] = onlyFieldOf(value) ?? [];
  return name === "id" && (Predicate.isString(held) || Predicate.isNumber(held))
    ? String(held)
    : undefined;
};

/** Every value of `fields` given by its id, with the field it stands in, in order. */
export const choicesIn = (fields: Value) =>
  Object.entries(isRecord(fields) ? fields : {}).flatMap(([field, held]) =>
    (isList(held) ? held : [held]).flatMap(withChild).flatMap((value) => {
      const id = idIn(value);
      return id === undefined ? [] : [{ field, id }];
    })
  );

/** Jira's own fields that hold a text; every other takes an object that says what is meant. */
const TEXTS = new Set([
  "description",
  "duedate",
  "environment",
  "labels",
  "summary",
]);
const isPlain = (value: Schema.Json) =>
  Predicate.isString(value) || Predicate.isNumber(value);

/** The custom fields of `fields` given as a text or a number, which may be an id nobody reads. */
export const plainFieldsIn = (fields: Value) =>
  customFieldsIn(fields).filter((field) =>
    [valueAt(fields, field) ?? null].flat().some(isPlain)
  );

/**
 * Why the fields of a request at `path` are refused: a file by a temporary id, or an id in place of
 * a text, both of which tell the person nothing.
 */
export const wrongFields = (path: string) => (given: Given) => {
  const fields = valueAt(given, ...path.split("."));
  if (!isRecord(fields)) {
    return;
  }
  if (Object.keys(fields).some((field) => field.toLowerCase() === FILES)) {
    return `${path}.${FILES} is not taken: a temporary id tells the person nothing. Raise the request, then jira-service-management::attachments::add takes the files themselves`;
  }
  const bare = Object.entries(fields).find(
    ([field, held]) =>
      // Free words in place of a field's name have no line, and are refused for that.
      FIELD.test(field) &&
      !CUSTOM.test(field) &&
      !TEXTS.has(field) &&
      (isList(held) ? held : [held]).some(isPlain)
  );
  return bare === undefined
    ? undefined
    : `${path}.${bare[0]} has to say what it means: { "id": "2" } for a choice, { "accountId": "…" } for a person, not a text that may be an id`;
};

/** How Jira names a thing in a field: by a word a person knows. */
const WORDS = new Set(["key", "name", "value"]);

/** The field that holds a request's title. */
const TITLE = "summary";

/** One value of a field. A text that is one of several, such as a label, is a name. */
const plain = (value: Schema.Json, call: LineOf<string>, inQuotes?: Whole) => {
  if (value === null) {
    return "none";
  }
  if (Predicate.isString(value)) {
    return cut(value, call.most, inQuotes);
  }
  if (Predicate.isNumber(value) || Predicate.isBoolean(value)) {
    return String(value);
  }
  if (isRecord(value) && value.type === "doc") {
    return richText("")(value, call)?.trim();
  }
  const [name, held] = onlyFieldOf(value) ?? [];
  if (name === undefined || !Predicate.isString(held)) {
    return;
  }
  if (name === "accountId") {
    return call.holder(held);
  }
  return WORDS.has(name) ? whole(held) : undefined;
};

/** The fields of a request, each with its name and value. */
export const requestFields: Show = (value, call) => {
  if (!isRecord(value)) {
    return;
  }
  const custom = customFieldsIn(value);
  const choices = call.names("choices");
  let next = 0;
  const one = (held: Schema.Json, inQuotes?: Whole) => {
    const id = idIn(held);
    if (id === undefined) {
      return plain(held, call, inQuotes);
    }
    const name = choices[next];
    next += 1;
    return name === undefined ? undefined : `${whole(name)} (${whole(id)})`;
  };
  const said = (held: Schema.Json, inQuotes?: Whole) =>
    every(withChild(held).map((each) => one(each, inQuotes)))?.join(" > ");
  const called = (field: string) => {
    if (CUSTOM.test(field)) {
      const name = call.names("fields")[custom.indexOf(field)];
      return name === undefined
        ? undefined
        : `${quoted(name, call.most)} (${field.replace(CUSTOM_ID, "id ")})`;
    }
    // Jira has no field with a space or a comma in its id: such words would read as the line's.
    return isOwn(field) ? field : undefined;
  };
  return every(
    Object.entries(value).map(([field, held]) => {
      const name = called(field);
      const values =
        isList(held) && held.length > 0
          ? every(held.map((each) => said(each, whole)))?.join(" + ")
          : said(
              isList(held) ? null : held,
              field === TITLE ? whole : undefined
            );
      return name === undefined ? undefined : after(`${name} `, values);
    })
  )?.join(", ");
};
