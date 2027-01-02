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

/** Request kinds and their fields come from discovery, never from the keys of a caller's map. */
export const fieldNames = (table: FieldTable) =>
  [...table.values()].flatMap((fields) => [...fields.keys()]);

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
  readonly type: string | undefined;
  readonly value: Json | undefined;
}

/**
 * Whether an empty one of a type is a value: a color that may be none is transparent then, and one of
 * red, green and blue is taken to be black, since Google leaves zeros out.
 */
const isColor = (table: FieldTable, type: string | undefined) => {
  const parts = table.get(type ?? "");
  return (
    type === "OptionalColor" ||
    ["blue", "green", "red"].every((part) => parts?.has(part) === true)
  );
};

/**
 * Whether something of a type says anything. An object or a list with nothing in it, at any depth, is
 * a field without a value to Google, which resets all there is in it.
 */
const saysAnything = (
  table: FieldTable,
  type: string | undefined,
  value: Json | undefined
): boolean => {
  if (value === undefined || value === null) {
    return false;
  }
  if (isList(value)) {
    return value.some((each) => saysAnything(table, type, each));
  }
  if (!isObject(value) || isColor(table, type)) {
    return true;
  }
  const fields = table.get(type ?? "");
  return Object.entries(value).some(([name, inside]) => {
    const field = fields?.get(name);
    return field?.keyed === true && isObject(inside)
      ? Object.values(inside).some((each) =>
          saysAnything(table, field.type, each)
        )
      : saysAnything(table, field?.type, inside);
  });
};

/** The other name Google has for the same thing, such as a color and the style with that color. */
type TwinOf = (name: string) => string | undefined;

/** What a mask's path names in what is given, by Google's names, or why it is not taken. */
const namedBy = (
  table: FieldTable,
  root: string | undefined,
  given: Json | undefined,
  mask: string,
  twinOf?: TwinOf
): string | readonly Named[] => {
  let type = root;
  let value = given;
  const path: string[] = [];
  const inside = (name: string, { type: held }: Field): Named => {
    const twin = twinOf?.(name);
    const said = isObject(value) ? value : {};
    return {
      path: [...path, name].join("."),
      type: held,
      value: said[name] ?? (twin === undefined ? undefined : said[twin]),
    };
  };
  for (const step of mask.trim().split(".")) {
    const fields = table.get(type ?? "") ?? new Map<string, Field>();
    // Every field there is, so each without a value is one that goes back to the default.
    if (step === "*") {
      return [...fields].map(([name, field]) => inside(name, field));
    }
    // Google takes a mask's font_size too.
    const name = step.replaceAll(/_[a-z]/gu, (at) => at.slice(1).toUpperCase());
    const field = fields.get(name);
    if (field === undefined) {
      const has = [...fields.keys()].join(", ");
      // A piece of a comma-separated or dotted mask is no longer the input the formatter sees.
      const unknown = fieldName(name) === name ? "…" : "of that name";
      return `fields names no field ${unknown} of Google's ${type ?? "request"}${has === "" ? "" : `, which has ${has}`}`;
    }
    ({ type, value } = inside(name, field));
    path.push(name);
  }
  return [{ path: path.join("."), type, value }];
};

/**
 * The fields that a mask names of something of a type and that are given no value, by their path, so
 * that Google resets them; or why the mask is not taken.
 */
export const unsetBy = (
  table: FieldTable,
  type: string | undefined,
  given: Json | undefined,
  mask: Json,
  twinOf?: TwinOf
): readonly string[] | string => {
  if (!isText(mask)) {
    return "fields is the names of the fields as text";
  }
  const unset: string[] = [];
  for (const path of mask.split(",")) {
    const named = namedBy(table, type, given, path, twinOf);
    if (isText(named)) {
      return named;
    }
    unset.push(
      ...named.flatMap((one) =>
        saysAnything(table, one.type, one.value) ? [] : [one.path]
      )
    );
  }
  return unset;
};

/** The names of a call's own that are fields Google has, which a message may repeat; any other may be a person's words. */
export const knownAmong = (
  names: readonly string[],
  isKnown: (kind: string, path: string) => boolean
) =>
  names.filter((name) => {
    const [kind = "", ...path] = name.split(".");
    return isKnown(kind, path.join("."));
  });

/** Whether a path without a * names a field of a type. */
export const isFieldOf = (
  table: FieldTable,
  type: string | undefined,
  path: string
) => !path.includes("*") && !isText(namedBy(table, type, undefined, path));

/** The part of a kind of request that its mask is about, its style or its properties, and its type. */
const maskedPart = (table: FieldTable, kind: string) => {
  const parts = table.get(table.get("Request")?.get(kind)?.type ?? "");
  const [part = "", held] =
    [...(parts ?? [])].find(
      ([name, { type }]) => type !== undefined && MASKED.test(name)
    ) ?? [];
  return { part, type: held?.type };
};

type Requests = readonly Readonly<Record<string, Json>>[];

/** Each field that requests reset, as its kind and the field, with how many of them do; or why a mask is not taken. */
export const resetIn = (
  table: FieldTable,
  requests: Requests
): ReadonlyMap<string, number> | string => {
  const reset = new Map<string, number>();
  for (const [kind, asked] of requests.flatMap((one) => Object.entries(one))) {
    // Google may read a list of one as that one, which nothing here looked into.
    if (!isObject(asked)) {
      return `${kind}: it is one object with Google's fields`;
    }
    const { part, type } = maskedPart(table, kind);
    const unset =
      asked.fields === undefined
        ? []
        : unsetBy(table, type, asked[part], asked.fields);
    if (isText(unset)) {
      return `${kind}: ${unset}`;
    }
    for (const path of new Set(unset)) {
      const field = `${kind}.${path}`;
      reset.set(field, (reset.get(field) ?? 0) + 1);
    }
  }
  return reset;
};

/** What a call says it resets, for a function that takes Google's own requests. */
export const resets = Schema.optionalKey(
  Schema.Array(Schema.String).annotate({
    description:
      "What the requests reset to Google's default: every field one names in fields, where * is every field, and gives no value or an empty one, as its kind and the field, such as updateTextStyle.bold. A call that resets anything else, or names what it does not reset, is refused. A field given only in part, such as a border with its width alone, may lose its other parts, which is not refused: name the deepest fields.",
  })
);

/** Holds a call to what it says it resets: no more, and nothing that it does not. */
export const resetsSaid = (table: FieldTable) =>
  Schema.makeFilter(
    (input: {
      readonly requests: Requests;
      readonly resets?: readonly string[];
    }) => {
      const reset = resetIn(table, input.requests);
      if (isText(reset)) {
        return reset;
      }
      const said = new Set(input.resets);
      const unsaid = [...reset.keys()].filter((field) => !said.has(field));
      if (unsaid.length > 0) {
        return `${unsaid.join(", ")} would go back to Google's default: name in fields only what changes, give a value, or say it in resets`;
      }
      const wrong = [...said].filter((field) => !reset.has(field));
      if (wrong.length === 0) {
        return true;
      }
      const known = knownAmong(wrong, (kind, path) =>
        isFieldOf(table, maskedPart(table, kind).type, path)
      );
      return `resets names ${known.length === 0 ? "a field" : known.join(", ")} that no request resets`;
    }
  );
