// A worker reading another worker's answer or writing its own.
import * as JsonPointer from "effect/JsonPointer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaIssue from "effect/SchemaIssue";
import type { StandardSchemaV1 } from "effect/StandardSchema";

import type { WireSchema } from "./contract.ts";
import { jsonFormat } from "./json-format.ts";

const formatted = SchemaIssue.makeFormatterStandardSchemaV1({
  checkHook: () => "",
  leafHook: () => "",
});
type Key = string | number | undefined;
type Node = Schema.Json | undefined;
type Format = Schema.JsonObject;
/** What holds no keys, such as the null of a field that may be empty: it has no say in a name. */
const KEYLESS: ReadonlySet<Node> = new Set([
  "boolean",
  "integer",
  "null",
  "number",
  "string",
]);

const isList = (node: Node): node is Schema.JsonArray => Array.isArray(node);
const isFormat = (node: Node): node is Format =>
  Predicate.isObject(node) && !isList(node);

/** Only references within the contract, including Effect's named schemas under $defs. */
const referred = (root: Format, ref: Node): Node => {
  const path = Predicate.isString(ref)
    ? JsonPointer.parseUriFragment(ref)
    : undefined;
  if (path === undefined) {
    return undefined;
  }
  let node: Node = root;
  for (const key of path) {
    if (!isFormat(node) || !Object.hasOwn(node, key)) {
      return undefined;
    }
    node = node[key];
  }
  return node;
};

/** Expand just this position. A recursive schema can occur again after the next step. */
const branches = (root: Format, here: readonly Node[]): Format[] => {
  const pending = new Set(here);
  const forms: Format[] = [];
  for (const node of pending) {
    if (!isFormat(node)) {
      return [];
    }
    if (node.$ref !== undefined) {
      pending.add(referred(root, node.$ref));
    }
    const groups = [node.anyOf, node.oneOf, node.allOf].filter(
      (group) => group !== undefined
    );
    for (const group of groups) {
      if (!isList(group) || group.length === 0) {
        return [];
      }
      for (const branch of group) {
        pending.add(branch);
      }
    }
    if (
      (node.$ref === undefined && groups.length === 0) ||
      node.properties !== undefined ||
      node.patternProperties !== undefined ||
      isFormat(node.additionalProperties) ||
      node.items !== undefined
    ) {
      forms.push(node);
    }
  }
  return forms;
};

interface Step {
  readonly key: Key;
  readonly next: readonly Node[];
}
const UNKNOWN: Step = { next: [], key: undefined };

const stepIn = (node: Format, key: PropertyKey): Step | undefined => {
  if (Predicate.isNumber(key) && node.type === "array") {
    const first = isList(node.prefixItems) ? node.prefixItems : [];
    return {
      next: [key < first.length ? first[key] : node.items],
      key,
    };
  }
  if (!Predicate.isString(key) || node.type !== "object") {
    return undefined;
  }
  const { properties, additionalProperties, patternProperties } = node;
  // A plain struct has additionalProperties: true. A record gives its entries a schema.
  const entries: Node[] = isFormat(patternProperties)
    ? Object.values(patternProperties)
    : [];
  if (isFormat(additionalProperties)) {
    entries.push(additionalProperties);
  }
  if (isFormat(properties) && Object.hasOwn(properties, key)) {
    if (entries.length === 0) {
      return { next: [properties[key]], key };
    }
    entries.push(properties[key]);
  }
  return entries.length === 0 ? undefined : { next: entries, key: undefined };
};

/** A struct missing this property has no say. A record can hold the same name as data. */
const stepAt = (
  root: Format,
  here: readonly Node[],
  key: PropertyKey
): Step => {
  const candidates = branches(root, here)
    .filter((node) => !KEYLESS.has(node.type))
    .map((node) => stepIn(node, key));
  const steps =
    Predicate.isString(key) && candidates.some((step) => step?.key === key)
      ? candidates.filter((step) => step !== undefined)
      : candidates;
  const [first] = steps;
  return first === undefined ||
    steps.some((step) => step === undefined || step.key !== first.key)
    ? UNKNOWN
    : { next: steps.flatMap((step) => step?.next ?? []), key: first.key };
};

export const formatOf = (schema: Schema.Top) =>
  Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.JsonObject)(jsonFormat(schema))
  );

/** Only fields declared here, and positions the list really has. A check can give any path. */
interface Location {
  readonly root: Format;
  readonly path: StandardSchemaV1.Issue["path"];
  readonly value: unknown;
}

export const safePath = ({ root, path, value }: Location): readonly Key[] => {
  let here: readonly Node[] = [root];
  let at = value;
  const keys: Key[] = [];
  for (const part of path ?? []) {
    const key = Predicate.hasProperty(part, "key") ? part.key : part;
    const isPlace =
      !Predicate.isNumber(key) ||
      (Array.isArray(at) &&
        Number.isInteger(key) &&
        key >= 0 &&
        key < at.length &&
        Object.hasOwn(at, key));
    const step = isPlace ? stepAt(root, here, key) : UNKNOWN;
    keys.push(step.key);
    here = step.next;
    at = Predicate.hasProperty(at, key) ? at[key] : undefined;
  }
  return keys;
};

const placeOf = (key: Key) => {
  if (key === undefined) {
    return "[…]";
  }
  return Predicate.isNumber(key) ? `[${key}]` : `.${key}`;
};

/** Where an answer or a declared failure did not fit, without any of the check's words. */
export const answerPlace = <O>(
  schema: WireSchema<O> | undefined,
  raised: Schema.SchemaError | undefined,
  answer: O
): string => {
  try {
    if (raised === undefined || schema === undefined) {
      return "";
    }
    const path = formatted(raised.issue).issues[0]?.path;
    if (path === undefined || path.length === 0) {
      return "";
    }
    const root = formatOf(schema);
    if (root === undefined) {
      return "";
    }
    const place = safePath({ root, path, value: answer }).map(placeOf).join("");
    return ` (at ${place.replace(/^\./u, "")})`;
  } catch {
    // A check can supply a path that throws when read, and so can the answer.
    return "";
  }
};
