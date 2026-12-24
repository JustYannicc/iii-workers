// The fields of Google's own request objects, for a function that takes those as they are: one Google
// adds, or one spelled otherwise, is refused by name until somebody looked at what it does. Google's
// discovery document of each API has the tables (https://docs.googleapis.com/$discovery/rest).
import { Schema } from "effect";

import { fieldName } from "./words.ts";

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

interface Field {
  /** Whether it is a map: its keys are the caller's, its values of the type. */
  readonly keyed: boolean;
  /** The type of what it holds; undefined for a value that is no object. */
  readonly type: string | undefined;
}
/** The fields of each type, by its name. */
export type FieldTable = ReadonlyMap<string, ReadonlyMap<string, Field>>;

/**
 * A table as text: `Type: field other=Type map=*Type` for each type, a line with more space before
 * it going on with the one above. A list is written as what it holds.
 */
export const fieldTable = (text: string): FieldTable => {
  const types = new Map<string, Map<string, Field>>();
  let fields = new Map<string, Field>();
  for (const word of text.trim().split(/\s+/u)) {
    if (word.endsWith(":")) {
      fields = new Map();
      types.set(word.slice(0, -1), fields);
    } else {
      const [name = "", held] = word.split("=");
      const keyed = held?.startsWith("*") === true;
      const type = keyed ? held.slice(1) : held;
      fields.set(name, { keyed, type: type === "" ? undefined : type });
    }
  }
  return types;
};

/** What else is asked of a field: why its value is not taken, undefined when it is. */
export type Held = (
  type: string,
  field: string,
  value: Json
) => string | undefined;

/** Why Google's object is not taken as `type`, at any depth; undefined when it is. */
export const whyNotTaken = (
  table: FieldTable,
  type: string,
  value: Json,
  held?: Held
): string | undefined => {
  const first = (
    each: readonly Json[],
    of: string | undefined
  ): string | undefined => {
    for (const one of each) {
      const why = whyNot(one, of);
      if (why !== undefined) {
        return why;
      }
    }
    return undefined;
  };
  const whyNot = (one: Json, of: string | undefined): string | undefined => {
    if (isList(one)) {
      return first(one, of);
    }
    if (!isObject(one)) {
      return undefined;
    }
    if (of === undefined) {
      const [name = "of that name"] = Object.keys(one);
      return `it takes no field ${fieldName(name)} there`;
    }
    const fields = table.get(of);
    for (const [name, inside] of Object.entries(one)) {
      const field = fields?.get(name);
      if (field === undefined) {
        return `it takes no field ${fieldName(name)} in Google's ${of}`;
      }
      const why =
        held?.(of, name, inside) ??
        (field.keyed && isObject(inside)
          ? first(Object.values(inside), field.type)
          : whyNot(inside, field.type));
      if (why !== undefined) {
        return why;
      }
    }
    return undefined;
  };
  return whyNot(value, type);
};
