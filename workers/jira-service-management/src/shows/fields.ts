// How the fields of a new request show in the line a person reads: each by its name and its value,
// a custom field by the name the call carries, a value given by its id by what it is called, with
// the id beside it. What has no words refuses the call.
import { cut, richText, whole } from "atlassian";
import type { LineOf, Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

import { after, every, isList, isRecord } from "./parts.ts";

const CUSTOM = /^customfield_\d+$/u;
const FIELD = /^[A-Za-z][\w-]*$/u;

type Value = Schema.Json | undefined;

export const customFieldsIn = (fields: Value): readonly string[] =>
  isRecord(fields) ? Object.keys(fields).filter((id) => CUSTOM.test(id)) : [];

/** The one field of `value` and what it holds; undefined when it has none or more. */
const onlyFieldOf = (value: Schema.Json) => {
  const [first, ...more] = isRecord(value) ? Object.entries(value) : [];
  return more.length === 0 ? first : undefined;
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
    (isList(held) ? held : [held]).flatMap((value) => {
      const id = idIn(value);
      return id === undefined ? [] : [{ field, id }];
    })
  );

/** How Jira names a thing in a field: by a word a person knows. */
const WORDS = new Set(["key", "name", "value"]);

const plain = (value: Schema.Json, call: LineOf<string>) => {
  if (value === null) {
    return "none";
  }
  if (Predicate.isString(value)) {
    return cut(value, call.most);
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
    return whole(call.person(held));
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
  const said = (held: Schema.Json) => {
    const id = idIn(held);
    if (id === undefined) {
      return plain(held, call);
    }
    const name = choices[next];
    next += 1;
    return name === undefined ? undefined : `${whole(name)} (${whole(id)})`;
  };
  const called = (field: string) => {
    if (CUSTOM.test(field)) {
      const name = call.names("fields")[custom.indexOf(field)];
      return name === undefined ? undefined : whole(name);
    }
    // Jira has no field with a space or a comma in its id: such words would read as the line's.
    return FIELD.test(field) ? field : undefined;
  };
  return every(
    Object.entries(value).map(([field, held]) => {
      const name = called(field);
      const one =
        isList(held) && held.length > 0
          ? every(held.map(said))?.join(" + ")
          : said(isList(held) ? null : held);
      return name === undefined ? undefined : after(`${name} `, one);
    })
  )?.join(", ");
};
