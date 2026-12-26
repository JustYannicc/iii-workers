// The check that no contract or settings admit NaN or ±Infinity. It reads the JSON Schema, whose
// code is 16 kB in a bundle, so a console page gets finite.page.ts in its place (package.json's
// `browser`): the worker checked the same contracts when it loaded them.
import type * as Schema from "effect/Schema";

import { isObjectNode, jsonFormat } from "./json-format.ts";

const NON_FINITE = new Set(["NaN", "Infinity", "-Infinity"]);

const namesNonFinite = (node: unknown): boolean =>
  isObjectNode(node) &&
  ((Array.isArray(node.enum) &&
    node.enum.some((value) => NON_FINITE.has(String(value)))) ||
    (typeof node.const === "string" && NON_FINITE.has(node.const)));

const isNumberNode = (node: unknown): boolean =>
  isObjectNode(node) && (node.type === "number" || node.type === "integer");

/**
 * JSON pointers of the places in a JSON Schema that admit NaN or ±Infinity (as strings): an
 * `anyOf` or `oneOf` with a number branch beside a branch naming them, which is the shape
 * `Schema.Number` gives. A string `"Infinity"` elsewhere is a word, such as `Schema.Duration`'s
 * `_tag`, and passes.
 */
const nonFinitePlaces = (node: unknown, at = ""): string[] => {
  if (Array.isArray(node)) {
    return node.flatMap((child, index) =>
      nonFinitePlaces(child, `${at}/${index}`)
    );
  }
  if (!isObjectNode(node)) {
    return [];
  }
  const branches = [node.anyOf, node.oneOf].flatMap(
    (list): readonly unknown[] => (Array.isArray(list) ? list : [])
  );
  const admits = branches.some(isNumberNode) && branches.some(namesNonFinite);
  return [
    ...(admits ? [at === "" ? "/" : at] : []),
    ...Object.entries(node).flatMap(([key, child]) =>
      nonFinitePlaces(child, `${at}/${key}`)
    ),
  ];
};

/**
 * Refuse a schema whose JSON form admits NaN or ±Infinity: `Schema.Number` travels as
 * `anyOf[number, "NaN" | "Infinity" | "-Infinity"]`, so the engine, the console and every agent
 * would accept the strings, and the field's description disappears behind the `anyOf`.
 */
export const assertFinite = (where: string, schema: Schema.Top): void => {
  const places = nonFinitePlaces(jsonFormat(schema));
  if (places.length > 0) {
    throw new Error(
      `${where}: the schema admits NaN and ±Infinity at ${places.join(", ")} (Schema.Number); use Schema.Finite, or Schema.Int for whole numbers`
    );
  }
};
