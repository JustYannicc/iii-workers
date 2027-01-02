// A worker can name the fields it declares. A page never needs to build JSON Schema.
import * as Predicate from "effect/Predicate";
import type * as Schema from "effect/Schema";

import { answerPlace, formatOf, safePath } from "./answer-place.ts";
import { usePlaces } from "./error-places.ts";

type Node = Schema.Json | undefined;
const isSchema = (node: Node): node is Schema.JsonObject =>
  Predicate.isObject(node);
const isList = (node: Node): node is Schema.JsonArray => Array.isArray(node);
const list = (node: Node) => (isList(node) ? node : []);

/** Fixed names from the contract and choices in the schema, never examples or descriptions. */
const contractWords = (root: Schema.JsonObject, names?: Iterable<string>) => {
  const words = new Set(names);
  const visit = (node: Node) => {
    if (!isSchema(node)) {
      return;
    }
    if (isSchema(node.properties)) {
      for (const key of Object.keys(node.properties)) {
        words.add(key);
      }
    }
    for (const value of [node.const, ...list(node.enum)]) {
      if (Predicate.isString(value) || Predicate.isNumber(value)) {
        words.add(String(value));
      }
    }
    for (const group of [node.properties, node.patternProperties, node.$defs]) {
      if (isSchema(group)) {
        for (const child of Object.values(group)) {
          visit(child);
        }
      }
    }
    for (const child of [
      node.items,
      node.additionalProperties,
      ...list(node.prefixItems),
      ...list(node.anyOf),
      ...list(node.oneOf),
      ...list(node.allOf),
    ]) {
      visit(child);
    }
  };
  visit(root);
  return words;
};

usePlaces({
  answer: answerPlace,
  input: (spec, value) => {
    const root = formatOf(spec.input);
    if (root === undefined) {
      return;
    }
    return {
      names: contractWords(root, spec.inputNames?.()),
      at: (path) =>
        safePath({ root, path, value })
          .map((key) => `[${JSON.stringify(key ?? "…")}]`)
          .join(""),
    };
  },
});
