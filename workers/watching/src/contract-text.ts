// What contracts and schemas tell a reader, as the registry shows them: every description, title,
// literal, example, default and pattern, and the names they publish. The leak scan (leaks.ts)
// reads what this gathers.
import { Schema } from "effect";

import { patternTexts } from "./source-text.ts";
import type { Text } from "./source-text.ts";

/** Whether a JSON value is a string, a list or an object: what the walk below branches on. */
const isText = Schema.is(Schema.String);
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.JsonObject);

/** The strings a schema shows a reader at one key: descriptions, titles, literals, examples. */
const SHOWN = new Set([
  "const",
  "default",
  "description",
  "enum",
  "examples",
  "pattern",
  "title",
]);
/** The keys whose value is data a reader sees, of any shape. */
const VALUES = new Set(["const", "default", "examples"]);

/** Every key and string in a value, at any depth. */
const everyString = (value: Schema.Json): string[] => {
  if (isText(value)) {
    return [value];
  }
  if (isList(value)) {
    return value.flatMap(everyString);
  }
  return isObject(value)
    ? Object.entries(value).flatMap(([key, each]) => [
        key,
        ...everyString(each),
      ])
    : [];
};

/** The keys whose strings are names the schema publishes. */
const NAMING = new Set(["const", "enum"]);

const walk = (node: Schema.Json, texts: string[], names: Set<string>): void => {
  if (isList(node)) {
    for (const each of node) {
      walk(each, texts, names);
    }
    return;
  }
  if (!isObject(node)) {
    return;
  }
  for (const [key, value] of Object.entries(node)) {
    if (VALUES.has(key) && (isList(value) || isObject(value))) {
      // An example, a default or a constant that is an object is data, not schema: every key and
      // string in it is read.
      texts.push(...everyString(value));
      continue;
    }
    if (SHOWN.has(key)) {
      for (const shown of [value].flat()) {
        if (isText(shown)) {
          // A pattern is read as a regular expression's source (patternTexts).
          texts.push(...(key === "pattern" ? patternTexts(shown) : [shown]));
          if (NAMING.has(key)) {
            names.add(shown);
          }
        }
      }
    }
    if (key === "properties" && isObject(value)) {
      for (const name of Object.keys(value)) {
        names.add(name);
      }
    }
    walk(value, texts, names);
  }
};

const toJson = Schema.decodeUnknownSync(Schema.Json);

/**
 * What a schema tells a reader, as the registry shows it: every description, title, literal,
 * example, default and pattern, and the name of every definition it refers to; and the names it
 * publishes (its fields and literals). Its definitions' names are read, not published: a type's
 * name is a leak like any other.
 */
export const schemaTexts = (schema: Schema.Top) => {
  const texts: string[] = [];
  const names = new Set<string>();
  const document = Schema.toJsonSchemaDocument(schema);
  // The document as JSON, which it is: what the walk reads is parsed here, once.
  walk(toJson(document.schema), texts, names);
  walk(toJson(document.definitions), texts, names);
  texts.push(...Object.keys(document.definitions));
  return { definitions: Object.keys(document.definitions), names, texts };
};

const SchemaValue = Schema.declare((value): value is Schema.Top =>
  Schema.isSchema(value)
);
/** What the scan reads of a contract: any value of this shape is one. */
const ScannedContract = Schema.Struct({
  description: Schema.String,
  error: Schema.optional(Schema.UndefinedOr(SchemaValue)),
  id: Schema.String,
  input: SchemaValue,
  output: SchemaValue,
});
export type Contract = typeof ScannedContract.Type;
/** Whether a module's export is a contract: `Object.values(contracts).filter(isContract)`. */
export const isContract = Schema.is(ScannedContract);

/**
 * What contracts tell a reader: their descriptions, and the annotations of their input, output
 * and failures, each read where it is the contract's id; and the names they publish.
 */
export const contractTexts = (contracts: Iterable<Contract>) => {
  const texts: Text[] = [];
  const names = new Set<string>();
  const definitions = new Set<string>();
  for (const contract of contracts) {
    texts.push({ text: contract.description, where: contract.id });
    const sides = [contract.input, contract.output, contract.error].filter(
      (side) => side !== undefined
    );
    for (const side of sides) {
      const found = schemaTexts(side);
      texts.push(...found.texts.map((text) => ({ text, where: contract.id })));
      for (const name of found.names) {
        names.add(name);
      }
      for (const name of found.definitions) {
        definitions.add(name);
      }
    }
  }
  return { definitions, names, texts };
};
