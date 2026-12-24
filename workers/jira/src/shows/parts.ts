// What the shows share: telling JSON's shapes apart, and saying a whole only when every part of it
// has words.
import { textAt } from "atlassian";
import type { Show } from "atlassian";
import { Predicate } from "effect";
import type { Schema } from "effect";

type Value = Schema.Json | undefined;

export const isRecord = (value: Value): value is Schema.JsonObject =>
  Predicate.isObject(value);
export const isList = (value: Value): value is Schema.JsonArray =>
  Array.isArray(value);

/** Every one of `parts`; undefined when one has no words. */
export const every = (parts: readonly (string | undefined)[]) => {
  const said = parts.filter((part) => part !== undefined);
  return said.length === parts.length ? said : undefined;
};

/** What `say` answers for each of a list, together; undefined when it is no list or one has no words. */
export const eachOf = (
  value: Value,
  say: (one: Schema.Json, at: number) => string | undefined
) => (isList(value) ? every(value.map(say)) : undefined);

/** Whether `value` has no field but those of `names`. */
export const hasOnly = (value: Schema.JsonObject, names: readonly string[]) =>
  Object.keys(value).every((name) => names.includes(name));

/** `said` with `before` ahead of it; undefined when there is nothing to say. */
export const after = (before: string, said: string | undefined) =>
  said === undefined ? undefined : `${before}${said}`;

/** One of a few texts Atlassian defines, each by what it means; any other has no words. */
export const meaning = (meanings: Readonly<Record<string, string>>): Show => {
  const known = new Map(Object.entries(meanings));
  return (value) => known.get(textAt({ value }, "value") ?? "");
};
