// Calls a contract takes, made from its own JSON Schema: for a check of every function there is, a new one
// among them, that nobody wrote an example for. Not every input takes one: a check of its own can ask for
// more than its schema says.
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";

import type { AnySpec } from "./contract.ts";
import { jsonFormat } from "./json-format.ts";

/** An id as the engine's are. */
export const CONNECTION = "7c1e0b52-93d4-4f0e-8a3b-6d2f1c9e4a70";

type Json = Schema.Json;
/** A JSON Schema, or a part of one. */
type Format = Schema.JsonObject;

const isFormat = Schema.is(Schema.JsonObject);
export const formatOf = (value: Json | undefined): Format =>
  isFormat(value) ? value : {};
const isList = Schema.is(Schema.Array(Schema.Json));
const listOf = (value: Json | undefined): readonly Json[] =>
  isList(value) ? value : [];
const formatsIn = (value: Json | undefined) => listOf(value).filter(isFormat);

/** A schema and those it is joined with (`allOf`), which hold a value's bounds. */
const joined = (format: Format) => [format, ...formatsIn(format.allOf)];

/** Texts of the kinds inputs ask for: a text's pattern takes the first of them that fits. */
const TEXTS = [
  "group/project",
  "a",
  "example",
  "10001",
  "1",
  "PROJ-1",
  "2026-12-25",
  "2026-12-25T09:00:00Z",
  "2026-12-25T09:00:00.000Z",
  "2026-12-25T09:00:00",
  "2026-12-25T09:00",
  "09:00",
  "ada@example.com",
  "https://example.com/a",
  "example.com",
  "a/b",
  "/a",
  "A1",
  "en",
  "en_US",
  "Europe/Paris",
  "text/plain",
  "#aabbcc",
  "aGk=",
  "a".repeat(32),
  "0".repeat(40),
  "a".repeat(64),
  CONNECTION,
  "+41441234567",
  "CHF",
];

const textFor = (format: Format): string => {
  const patterns = joined(format).flatMap(({ pattern }) =>
    Predicate.isString(pattern) ? [new RegExp(pattern, "u")] : []
  );
  const least = Math.max(
    1,
    ...joined(format).flatMap(({ minLength }) =>
      Predicate.isNumber(minLength) ? [minLength] : []
    )
  );
  return (
    TEXTS.find(
      (text) =>
        text.length >= least && patterns.every((pattern) => pattern.test(text))
    ) ?? "a".repeat(least)
  );
};

const numberFor = (format: Format): number => {
  const bounds = joined(format).flatMap(({ exclusiveMinimum, minimum }) => [
    ...(Predicate.isNumber(minimum) ? [minimum] : []),
    ...(Predicate.isNumber(exclusiveMinimum) ? [exclusiveMinimum + 1] : []),
  ]);
  return bounds.length === 0 ? 1 : Math.max(...bounds);
};

/** Which fields to give beside those a schema needs, by their name and how deep they stand. */
type Chosen = (name: string, depth: number) => boolean;

/** Which form and which word a call is made with. */
interface Turn {
  readonly form: number;
  readonly word: number;
}

/** Where in a schema a value is made: the whole of it, for its references, and how deep. */
interface At {
  readonly chosen: Chosen;
  readonly depth: number;
  /** Which of several forms a value takes, and which of several words: the count goes round. */
  readonly turn: Turn;
  readonly whole: Format;
}
/** Deeper than any input here; a schema that refers to itself ends there. */
const DEEPEST = 8;

/** The schema a reference (`#/$defs/Name`) names. */
const referred = (whole: Format, ref: string): Format => {
  let at: Json | undefined = whole;
  for (const step of ref.replace(/^#\//u, "").split("/")) {
    at = formatOf(at)[step];
  }
  return formatOf(at);
};

/** The one schema that says what a value is, where another only leads to it. */
const leadsTo = (
  format: Format,
  whole: Format,
  form = 0
): Format | undefined => {
  if (Predicate.isString(format.$ref)) {
    return referred(whole, format.$ref);
  }
  if (format.properties !== undefined || format.type !== undefined) {
    return undefined;
  }
  const forms = [format.anyOf, format.oneOf].flatMap(formatsIn);
  return forms.at(form % (forms.length || 1)) ?? formatsIn(format.allOf).at(0);
};

/** A key a record takes, and what stands under it; nothing for an object with fields of its own names. */
const underAnyKey = (
  format: Format
): readonly (readonly [string, Format])[] => {
  const [[pattern, value] = []] = Object.entries(
    formatOf(format.patternProperties)
  );
  if (pattern !== undefined) {
    return [[textFor({ pattern }), formatOf(value)]];
  }
  return isFormat(format.additionalProperties) &&
    Object.keys(format.additionalProperties).length > 0
    ? [[textFor(formatOf(format.propertyNames)), format.additionalProperties]]
    : [];
};

const objectFor = (format: Format, at: At): Json => {
  const { chosen, depth } = at;
  const below = { ...at, depth: depth + 1 };
  const needed = new Set(listOf(format.required));
  const fields: (readonly [string, Json])[] = [
    ...underAnyKey(format).map(
      ([key, value]) => [key, valueFor(value, below)] as const
    ),
    ...Object.entries(formatOf(format.properties)).flatMap(([name, field]) =>
      needed.has(name) || chosen(name, depth)
        ? [[name, valueFor(formatOf(field), below)] as const]
        : []
    ),
  ];
  return Object.fromEntries(fields);
};

const listFor = (format: Format, at: At): Json => {
  const [least = 1] = joined(format).flatMap(({ minItems }) =>
    Predicate.isNumber(minItems) ? [minItems] : []
  );
  const item = { ...at, depth: at.depth + 1 };
  return Array.from({ length: least }, () =>
    valueFor(formatOf(format.items), item)
  );
};

const KINDS: ReadonlyMap<string, (format: Format, at: At) => Json> = new Map([
  ["array", listFor],
  ["boolean", () => true],
  ["integer", numberFor],
  ["null", () => null],
  ["number", numberFor],
  ["string", textFor],
]);

/** A value a JSON Schema takes, as far as the schema says it. */
const valueFor = (format: Format, at: At): Json => {
  const words = listOf(format.enum);
  const word = words.at(at.turn.word % (words.length || 1)) ?? format.const;
  if (word !== undefined) {
    return word;
  }
  const next = leadsTo(format, at.whole, at.turn.form);
  if (next !== undefined) {
    return at.depth < DEEPEST
      ? valueFor(next, { ...at, depth: at.depth + 1 })
      : null;
  }
  const make = Predicate.isString(format.type)
    ? KINDS.get(format.type)
    : undefined;
  return (make ?? objectFor)(format, at);
};

/** Every field there is. */
const isAny: Chosen = () => true;

/** Most forms or words a schema's calls go through: more than nearly any has, and it stays quick. */
const MOST_TURNS = 32;

/** How many forms a value has at most anywhere in a schema, and how many words. */
const turnsIn = (value: Json | undefined): Turn => {
  let form = 1;
  let word = 1;
  const parts: (Json | undefined)[] = [value];
  for (const part of parts) {
    if (isList(part)) {
      for (const each of part) {
        parts.push(each);
      }
    } else if (isFormat(part)) {
      form = Math.max(
        form,
        listOf(part.anyOf).length,
        listOf(part.oneOf).length
      );
      word = Math.max(word, listOf(part.enum).length);
      parts.push(...Object.values(part));
    }
  }
  return { form: Math.min(form, MOST_TURNS), word: Math.min(word, MOST_TURNS) };
};

const upTo = (many: number) => Array.from({ length: many }, (_, at) => at);

/**
 * Calls to try: with what is needed, with one more field each, with every field, at every depth. Then with
 * every field in each form and with each word a value of it can be.
 */
export const callsFor = (whole: Format): readonly Schema.JsonObject[] => {
  const turns = turnsIn(whole);
  const made = (chosen: Chosen, turn: Turn): readonly Schema.JsonObject[] => {
    // A call's own fields stand at its top, wherever the schema leads to them.
    let format = whole;
    for (let step = 0; step < DEEPEST; step += 1) {
      format = leadsTo(format, whole, turn.form) ?? format;
    }
    const call = objectFor(format, { chosen, depth: 0, turn, whole });
    return isFormat(call) ? [call] : [];
  };
  const first: Turn = { form: 0, word: 0 };
  let top = whole;
  for (let step = 0; step < DEEPEST; step += 1) {
    top = leadsTo(top, whole) ?? top;
  }
  const others = [
    ...upTo(turns.form).flatMap((form) => [
      { form, word: 0 },
      { form, word: form },
    ]),
    ...upTo(turns.word).map((word) => ({ form: 0, word })),
  ];
  return [
    ...made(() => false, first),
    ...Object.keys(formatOf(top.properties)).flatMap((name) =>
      made((other, depth) => depth === 0 && other === name, first)
    ),
    ...made((_name, depth) => depth === 0, first),
    ...made(isAny, first),
    ...others.flatMap((turn) => [
      ...made(() => false, turn),
      ...made(isAny, turn),
    ]),
  ];
};

/** Where each text of any words can stand in a call, as `items.[].name`; one under a key of any name is left out. */
export const textFieldsOf = (whole: Format): ReadonlySet<string> => {
  const found = new Set<string>();
  const look = (
    format: Format,
    at: readonly string[],
    seen: readonly string[]
  ) => {
    if (format.enum !== undefined || format.const !== undefined) {
      return;
    }
    if (Predicate.isString(format.$ref)) {
      if (!seen.includes(format.$ref)) {
        look(referred(whole, format.$ref), at, [...seen, format.$ref]);
      }
      return;
    }
    for (const form of [format.anyOf, format.oneOf, format.allOf].flatMap(
      formatsIn
    )) {
      look(form, at, seen);
    }
    if (format.type === "string") {
      found.add(at.join("."));
    }
    if (isFormat(format.items)) {
      look(format.items, [...at, "[]"], seen);
    }
    for (const [name, field] of Object.entries(formatOf(format.properties))) {
      look(formatOf(field), [...at, name], seen);
    }
  };
  look(whole, [], []);
  return found;
};

/** An input's JSON Schema, as the engine lists it. */
export const jsonOf = (spec: AnySpec): Json =>
  Option.getOrElse(
    Schema.decodeUnknownOption(Schema.Json)(jsonFormat(spec.input)),
    (): Json => ({})
  );
