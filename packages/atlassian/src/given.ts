// Reading a generated function's input, which its contract knows only as an object of JSON: the
// value at a path of it, as what a line or a lookup needs.
import { Predicate } from "effect";
import type { Schema } from "effect";

/** A generated function's input, already checked against its contract. */
export type Given = Schema.JsonObject;

type Value = Schema.Json | undefined;

/** Whether `value` holds others by name. */
const isRecord = (value: Value): value is Schema.JsonObject =>
  Predicate.isObject(value);

const isList = (value: Value): value is Schema.JsonArray =>
  Array.isArray(value);

/** What `given` holds at `path`; undefined where a step of it is not there. */
export const valueAt = (given: Value, ...path: readonly string[]): Value => {
  let value = given;
  for (const step of path) {
    if (!isRecord(value)) {
      return undefined;
    }
    value = value[step];
  }
  return value;
};

const asText = (value: Value): string | undefined =>
  Predicate.isString(value) ||
  Predicate.isNumber(value) ||
  Predicate.isBoolean(value)
    ? String(value)
    : undefined;

/** The text, number or yes/no at `path`, as text: `false` is not the same as not given. */
export const textAt = (given: Value, ...path: readonly string[]) =>
  asText(valueAt(given, ...path));

/** The list at `path`; empty when there is none. */
export const listAt = (
  given: Value,
  ...path: readonly string[]
): readonly Schema.Json[] => {
  const value = valueAt(given, ...path);
  return isList(value) ? value : [];
};

/** The texts, numbers and yes/nos of the list at `path`, as text. */
export const textsAt = (given: Value, ...path: readonly string[]): string[] =>
  listAt(given, ...path).flatMap((each) => asText(each) ?? []);
