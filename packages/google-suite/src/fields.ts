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

/** What Google calls the part of a request that its mask, `fields`, is about. */
const MASKED = /(?:Properties|Style)$|^style$/u;
const isText = Schema.is(Schema.String);

interface Named {
  readonly path: string;
  readonly value: Json | undefined;
}

/** What a mask's path names in what is given, by Google's names, or why it is not taken. */
const namedBy = (
  table: FieldTable,
  root: string | undefined,
  given: Json | undefined,
  mask: string
): string | readonly Named[] => {
  let type = root;
  let value = given;
  const path: string[] = [];
  const inside = (name: string): Named => ({
    path: [...path, name].join("."),
    value: isObject(value) ? value[name] : undefined,
  });
  for (const step of mask.trim().split(".")) {
    const fields = table.get(type ?? "") ?? new Map<string, Field>();
    // Every field there is, so each without a value is one that goes back to the default.
    if (step === "*") {
      return [...fields.keys()].map(inside);
    }
    // Google takes a mask's font_size too.
    const name = step.replaceAll(/_[a-z]/gu, (at) => at.slice(1).toUpperCase());
    const field = fields.get(name);
    if (field === undefined) {
      const has = [...fields.keys()].join(", ");
      return `fields names no field ${fieldName(name)} of Google's ${type ?? "request"}${has === "" ? "" : `, which has ${has}`}`;
    }
    ({ value } = inside(name));
    ({ type } = field);
    path.push(name);
  }
  return [{ path: path.join("."), value }];
};

/** The fields a request's mask names and gives no value, or why the mask is not taken. */
const resetBy = (
  table: FieldTable,
  kind: string,
  request: Json
): readonly string[] | string => {
  if (!isObject(request) || request.fields === undefined) {
    return [];
  }
  if (!isText(request.fields)) {
    return "fields is the names of the fields as text";
  }
  const parts = table.get(table.get("Request")?.get(kind)?.type ?? "");
  const [part = "", held] =
    [...(parts ?? [])].find(
      ([name, { type }]) => type !== undefined && MASKED.test(name)
    ) ?? [];
  const back: string[] = [];
  for (const path of request.fields.split(",")) {
    const named = namedBy(table, held?.type, request[part], path);
    if (isText(named)) {
      return named;
    }
    back.push(
      ...named.flatMap((one) =>
        one.value === undefined || one.value === null
          ? [`${kind}.${one.path}`]
          : []
      )
    );
  }
  return back;
};

/** What a call says it resets, for a function that takes Google's own requests. */
export const resets = Schema.optionalKey(
  Schema.Array(Schema.String).annotate({
    description:
      "What the requests reset to Google's default: every field one names in fields, where * is every field, and gives no value, as its kind and the field, such as updateTextStyle.bold. A call that resets anything else, or names what it does not reset, is refused.",
  })
);

/** Holds a call to what it says it resets: no more, and nothing that it does not. */
export const resetsSaid = (table: FieldTable) =>
  Schema.makeFilter(
    (input: {
      readonly requests: readonly Readonly<Record<string, Json>>[];
      readonly resets?: readonly string[];
    }) => {
      const said = new Set(input.resets);
      const done = new Set<string>();
      for (const request of input.requests) {
        for (const [kind, asked] of Object.entries(request)) {
          const by = resetBy(table, kind, asked);
          if (isText(by)) {
            return `${kind}: ${by}`;
          }
          for (const field of by) {
            done.add(field);
          }
        }
      }
      const unsaid = [...done].filter((field) => !said.has(field));
      if (unsaid.length > 0) {
        return `${unsaid.join(", ")} would go back to Google's default: name in fields only what changes, give a value, or say it in resets`;
      }
      return (
        said.size === done.size || "resets names a field that no request resets"
      );
    }
  );
