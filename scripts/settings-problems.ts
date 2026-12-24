import { isRecord, text } from "./worker-shape.ts";

type Node = ReturnType<
  typeof import("../packages/iii-effect/src/settings-entry.ts").settingsFormat
>;

/** A sentence that ends and is followed by another one. A semicolon hides one the same way. */
const ANOTHER_SENTENCE = /[.!?]["')\]]*\s+\S/u;

/** The schemas in a tuple's places and behind a key pattern. */
const placesOf = (schema: Node): readonly unknown[] => {
  const places: readonly unknown[] = Array.isArray(schema.prefixItems)
    ? schema.prefixItems
    : [];
  return isRecord(schema.patternProperties)
    ? [...places, ...Object.values(schema.patternProperties)]
    : places;
};

const oneSentence = (help: string) =>
  help.endsWith(".") && !help.includes(";") && !ANOTHER_SENTENCE.test(help);

/** Check the schema seen by the console, including lists, dictionaries and alternatives. */
export const settingsProblems = (
  root: Node,
  pending: readonly string[] = []
) => {
  const missing = new Set<string>();
  const long = new Set<string>();
  const named = new Set<string>();
  const visit = (schema: Node, prefix: string) => {
    if (text(schema.$ref)) {
      named.add(prefix.replace(/\.$/u, "") || "schema");
    }
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [key, field] of Object.entries(properties)) {
      const path = prefix + key;
      if (!isRecord(field) || !text(field.title) || !text(field.description)) {
        missing.add(path);
      } else if (!oneSentence(text(field.description))) {
        long.add(path);
      }
      if (isRecord(field)) {
        visit(field, `${path}.`);
      }
    }
    for (const nested of [
      schema.items,
      schema.additionalProperties,
      ...placesOf(schema),
    ]) {
      if (isRecord(nested)) {
        visit(nested, `${prefix}*.`);
      }
    }
    for (const variants of [schema.oneOf, schema.anyOf, schema.allOf]) {
      if (Array.isArray(variants)) {
        for (const variant of variants) {
          if (isRecord(variant)) {
            visit(variant, prefix);
          }
        }
      }
    }
  };
  visit(root, "");
  const problems = [...missing].flatMap((path) =>
    pending.includes(path)
      ? []
      : [
          `Setting ${path} needs a label and a sentence. Fix: annotate({ title, description }) on its schema.`,
        ]
  );
  for (const path of named) {
    problems.push(
      `Setting ${path} uses a named schema (a class, a recursive one or one with an identifier), which the console form cannot draw. Fix: a plain Schema.Struct without an identifier.`
    );
  }
  for (const path of long) {
    problems.push(
      `The help for setting ${path} is not one sentence. Fix: say what changing it does in one sentence that ends with a full stop, and move the rest to the README's Configuration section.`
    );
  }
  for (const path of pending) {
    if (!missing.has(path)) {
      problems.push(
        `Remove ${path} from scripts/settings-pending.json. It no longer needs an exception.`
      );
    }
  }
  return problems;
};
