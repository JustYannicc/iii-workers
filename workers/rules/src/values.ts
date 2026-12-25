// Walking a call's arguments, whatever their shape.
import { Predicate, Schema } from "effect";

const isMany = Schema.is(Schema.Array(Schema.Json));
export const isFields = Schema.is(Schema.Record(Schema.String, Schema.Json));

/** What a value holds one level down: a list's items or an object's values. */
const partsOf = (value: Schema.Json): readonly Schema.Json[] => {
  if (isMany(value)) {
    return value;
  }
  return isFields(value) ? Object.values(value) : [];
};

/** Every string inside a value, keys left out. */
export const stringsIn = (value: Schema.Json | undefined): string[] => {
  if (Predicate.isString(value)) {
    return [value];
  }
  return value === undefined ? [] : partsOf(value).flatMap(stringsIn);
};

/** Google takes a field's name in either spelling, `imageUrl` and `image_url`. */
const plain = (name: string) => name.replaceAll("_", "").toLowerCase();
const isOneOf = (name: string, fields: readonly string[]) =>
  fields.some((field) => plain(field) === plain(name));
/** A link in a text is written as an object with names of its own, one of them for its address. */
const isLink = (name: string, value: Schema.Json) =>
  plain(name) === "link" && isFields(value);

/** An argument that says what an answer should look like: a field it names holds no value. */
const DESCRIBES = "schema";

/** Every string under one of `fields`, however deep, but for what only describes an answer. */
export const valuesAt = (
  value: Schema.Json | undefined,
  fields: readonly string[]
): string[] => {
  if (isMany(value)) {
    return value.flatMap((each) => valuesAt(each, fields));
  }
  return isFields(value)
    ? Object.entries(value).flatMap(([key, each]) => {
        if (isOneOf(key, fields) && !isLink(key, each)) {
          return stringsIn(each);
        }
        return key === DESCRIBES ? [] : valuesAt(each, fields);
      })
    : [];
};

/** Every string in a link of a text, however deep the link stands. */
export const linksIn = (value: Schema.Json | undefined): string[] => {
  if (isMany(value)) {
    return value.flatMap(linksIn);
  }
  return isFields(value)
    ? Object.entries(value).flatMap(([key, each]) =>
        plain(key) === "link" ? stringsIn(each) : linksIn(each)
      )
    : [];
};

/** Every string, number and name in a value except what stands under one of `fields`. */
export const writtenBeside = (
  value: Schema.Json | undefined,
  fields: readonly string[]
): string[] => {
  if (Predicate.isString(value) || Predicate.isNumber(value)) {
    return [String(value)];
  }
  if (isMany(value)) {
    return value.flatMap((each) => writtenBeside(each, fields));
  }
  return isFields(value)
    ? Object.entries(value).flatMap(([key, each]) =>
        isOneOf(key, fields) ? [] : [key, ...writtenBeside(each, fields)]
      )
    : [];
};
