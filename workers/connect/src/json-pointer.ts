// Reading a service's answer by JSON pointer (RFC 6901), as a declaration names its fields: the
// answer is parsed as JSON first, and each value is checked against a schema where it is used.
import { Schema } from "effect";

export type Json = Schema.Json;

export const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
export const isList = Schema.is(Schema.Array(Schema.Json));
export const isText = Schema.is(Schema.NonEmptyString);
export const isNumber = Schema.is(Schema.Finite);

/** The value at a JSON pointer (RFC 6901), or undefined where there is none. */
export const at = (value: Json, pointer: string): Json | undefined => {
  if (pointer === "") {
    return value;
  }
  let current: Json | undefined = value;
  for (const raw of pointer.slice(1).split("/")) {
    const part = raw.replaceAll("~1", "/").replaceAll("~0", "~");
    if (isList(current)) {
      const index = Number(part);
      current = Number.isInteger(index) ? current[index] : undefined;
    } else if (isObject(current) && Object.hasOwn(current, part)) {
      current = current[part];
    } else {
      return undefined;
    }
  }
  return current;
};

/** The text, or number as text, at a pointer; undefined for anything else or nothing. */
export const textAt = (value: Json, pointer: string) => {
  const found = at(value, pointer);
  if (isText(found)) {
    return found;
  }
  return isNumber(found) ? String(found) : undefined;
};
