// An operation's input with only the fields its mark takes. Atlassian documents one body for
// reading and writing (assigning an issue takes a whole user), so most of a body does nothing or
// says something nobody would be shown. What is not taken is not in the contract, and a call that
// has it is refused by its name: dropped, it would run without what the caller meant.
import type { JsonSchema, Schema } from "effect";
import { Predicate } from "effect";

import type { InputSchema, OperationTable } from "./api.ts";
import type { Given } from "./given.ts";

const isRecord = (value: Schema.Json): value is Schema.JsonObject =>
  Predicate.isObject(value);

/** What every call may hold beside the fields its function takes; the engine adds the last. */
const ALWAYS = new Set(["account", "site", "_caller_worker_id"]);
const DEFS = "#/$defs/";

/** Taken fields as a tree: a leaf is taken whole. */
interface Taken {
  readonly below: ReadonlyMap<string, Taken>;
}

const treeOf = (paths: readonly string[]): Taken => {
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    const [first = "", ...rest] = path.split(".");
    const below = groups.get(first) ?? [];
    groups.set(first, rest.length === 0 ? below : [...below, rest.join(".")]);
  }
  return {
    below: new Map([...groups].map(([name, below]) => [name, treeOf(below)])),
  };
};

/** A schema itself, where it only names a shared one. */
const resolved = (table: OperationTable, schema: InputSchema): InputSchema => {
  const all: readonly InputSchema[] = Array.isArray(schema.allOf)
    ? schema.allOf
    : [];
  const [only] = all;
  const { $ref: ref } = only !== undefined && all.length === 1 ? only : schema;
  return Predicate.isString(ref) && ref.startsWith(DEFS)
    ? (table.defs[ref.slice(DEFS.length)] ?? schema)
    : schema;
};

/**
 * The fields a schema needs. One it names and does not have is Atlassian's slip (a bulk move needs
 * `targetToMultipleSourceMapping`, its field is `targetToSourcesMapping`), and nobody can give it.
 */
const requiredOf = ({ properties, required }: InputSchema) =>
  (Array.isArray(required) ? required.map(String) : []).filter(
    (name) => properties === undefined || properties[name] !== undefined
  );

/**
 * The field `name` of `schema`. An object Atlassian documents no fields of (an issue's `fields`, a
 * role's actors) has any: there a mark's own words say which, and no document can hold them to it.
 */
const fieldOf = (
  table: OperationTable,
  schema: InputSchema,
  name: string
): InputSchema | undefined => {
  const { additionalProperties, properties, type } = resolved(table, schema);
  if (properties !== undefined) {
    return properties[name];
  }
  if (type !== "object") {
    return undefined;
  }
  return Predicate.isObject(additionalProperties) ? additionalProperties : {};
};

/** What is wrong with taking `paths`: one that is not there, and one left out that is needed. */
export const takingProblems = (
  table: OperationTable,
  input: InputSchema,
  paths: readonly string[]
): string[] => {
  const look = (schema: InputSchema, taken: Taken, above: string): string[] => {
    if (taken.below.size === 0) {
      return [];
    }
    return [
      ...requiredOf(resolved(table, schema)).flatMap((name) =>
        taken.below.has(name)
          ? []
          : [`needs ${above}${name}, which it does not take`]
      ),
      ...[...taken.below].flatMap(([name, below]) => {
        const field = fieldOf(table, schema, name);
        return field === undefined
          ? [`has no field ${above}${name}`]
          : look(field, below, `${above}${name}.`);
      }),
    ];
  };
  const missing =
    paths.length === 0
      ? requiredOf(input).map((name) => `needs ${name}, which it does not take`)
      : [];
  return [...missing, ...look(input, treeOf(paths), "")];
};

/** Whether a path names a field of `input` as Atlassian documents it. */
export const isField = (
  table: OperationTable,
  input: InputSchema,
  path: string
): boolean => {
  let schema: InputSchema | undefined = input;
  for (const step of path.split(".")) {
    schema &&= fieldOf(table, schema, step);
  }
  return schema !== undefined;
};

/** `input` with only the fields of `paths`. */
export const narrowed = (
  table: OperationTable,
  input: InputSchema,
  paths: readonly string[]
): InputSchema => {
  const only = (schema: InputSchema, taken: Taken): InputSchema => {
    if (taken.below.size === 0) {
      return open(schema);
    }
    const whole = resolved(table, schema);
    const { properties: _all, ...rest } = whole;
    return {
      ...rest,
      // Open, so that a field nobody takes is still there for `strangersIn` to find.
      additionalProperties: true,
      properties: Object.fromEntries(
        [...taken.below].flatMap(([name, below]) => {
          const field = fieldOf(table, schema, name);
          return field === undefined ? [] : [[name, only(field, below)]];
        })
      ),
      required: requiredOf(whole).filter((name) => taken.below.has(name)),
    };
  };
  return paths.length === 0
    ? { ...input, properties: {}, required: [] }
    : only(input, treeOf(paths));
};

/**
 * A schema with every object of it open: decoding a closed one drops what it does not know without
 * a word. One of several closed forms becomes any of them, since open ones overlap; where Atlassian
 * gives an object fields of its own beside such forms, the fields say enough.
 */
const open = (schema: InputSchema): InputSchema => {
  const { allOf, anyOf, items, oneOf, properties, ...rest } = schema;
  const forms = Array.isArray(oneOf) ? oneOf : anyOf;
  if (Array.isArray(forms) && properties === undefined) {
    const { description } = rest;
    return {
      anyOf: forms.map(open),
      ...(description === undefined ? undefined : { description }),
    };
  }
  const isClosed = rest.additionalProperties === false;
  return Object.fromEntries(
    Object.entries({
      ...rest,
      additionalProperties: isClosed ? true : rest.additionalProperties,
      allOf: Array.isArray(allOf) ? allOf.map(open) : undefined,
      items: Predicate.isObject(items) ? open(items) : items,
      required: rest.required === undefined ? undefined : requiredOf(schema),
      properties:
        properties &&
        Object.fromEntries(
          Object.entries(properties).map(([name, field]) => [name, open(field)])
        ),
    }).filter(([, value]) => value !== undefined)
  );
};

/** The definitions inputs share, opened. The answers' own (`Answer.*`) stay as they are. */
export const openDefinitions = (
  defs: JsonSchema.Definitions
): JsonSchema.Definitions =>
  Object.fromEntries(
    Object.entries(defs).map(([name, schema]) => [
      name,
      name.startsWith("Answer.") ? schema : open(schema),
    ])
  );

/**
 * The fields of a call that its function does not take, each by its path. Where it takes fields
 * below a value, a value that has none (a list, a text, a number, null) is one: it would be sent, and
 * nothing of it shown.
 */
export const strangersIn = (
  given: Given,
  paths: readonly string[]
): string[] => {
  const look = (value: Schema.Json, taken: Taken, above: string): string[] =>
    isRecord(value)
      ? Object.entries(value).flatMap(([name, field]) => {
          const below = taken.below.get(name);
          if (below === undefined) {
            return above === "" && ALWAYS.has(name) ? [] : [`${above}${name}`];
          }
          if (below.below.size === 0) {
            return [];
          }
          return isRecord(field)
            ? look(field, below, `${above}${name}.`)
            : [`${above}${name}`];
        })
      : [];
  return look(given, treeOf(paths), "");
};
