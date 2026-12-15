import { isRecord, text } from "./worker-shape.ts";

type Node = ReturnType<
  typeof import("../packages/iii-effect/src/settings-entry.ts").settingsFormat
>;

/** Check the schema seen by the console, including lists, dictionaries and alternatives. */
export const settingsProblems = (
  root: Node,
  pending: readonly string[] = []
) => {
  const missing = new Set<string>();
  const visit = (schema: Node, prefix: string) => {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    for (const [key, field] of Object.entries(properties)) {
      const path = prefix + key;
      if (!isRecord(field) || !text(field.title) || !text(field.description)) {
        missing.add(path);
      }
      if (isRecord(field)) {
        visit(field, `${path}.`);
      }
    }
    for (const nested of [schema.items, schema.additionalProperties]) {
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
  for (const path of pending) {
    if (!missing.has(path)) {
      problems.push(
        `Remove ${path} from scripts/settings-pending.json. It no longer needs an exception.`
      );
    }
  }
  return problems;
};
