// The subset of JSON Schema emitted by the settings declarations. A draft belongs to ADE.
import type {
  ConfigFormProps,
  Host,
  JsonValue,
  ModelOption,
} from "@iii-dev/console-ui";
import { isBoolean, isNumber, isObject, isString } from "effect/Predicate";

export type Document = NonNullable<ConfigFormProps["schema"]>;
export type Fields = Exclude<
  JsonValue,
  string | boolean | number | null | JsonValue[]
>;

export const objectValue = (value: JsonValue | undefined): Fields =>
  isObject(value) && !Array.isArray(value) ? value : {};

export const node = (value: Document[string]): Document =>
  isObject(value) && !Array.isArray(value) ? value : {};

export const words = (value: Document[string]) =>
  isString(value) ? value : "";
export const choices = (value: Document[string]): string[] =>
  Array.isArray(value) ? value.filter(isString) : [];

export const displayName = (name: string) => {
  const label = name
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .replaceAll("_", " ")
    .toLowerCase();
  return label.charAt(0).toUpperCase() + label.slice(1);
};

export const limits = (schema: Document) => {
  const hints = [];
  if (isNumber(schema.minimum) && schema.minimum > Number.MIN_SAFE_INTEGER) {
    hints.push(`Minimum ${schema.minimum}`);
  }
  if (isNumber(schema.maximum) && schema.maximum < Number.MAX_SAFE_INTEGER) {
    hints.push(`Maximum ${schema.maximum}`);
  }
  if (isNumber(schema.exclusiveMinimum)) {
    hints.push(`Greater than ${schema.exclusiveMinimum}`);
  }
  if (isNumber(schema.exclusiveMaximum)) {
    hints.push(`Less than ${schema.exclusiveMaximum}`);
  }
  if (schema.type === "integer") {
    hints.push("Whole numbers");
  }
  return hints.join(" · ");
};

export const pointer = (path: readonly string[]) =>
  path
    .map((key) => `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`)
    .join("");

export const without = (value: Fields, key: string) => {
  const { [key]: omitted, ...rest } = value;
  return rest;
};

export const initial = (schema: Document): JsonValue => {
  const first = choices(schema.enum).at(0);
  if (first !== undefined) {
    return first;
  }
  if (Array.isArray(schema.anyOf)) {
    return initial(node(schema.anyOf[0]));
  }
  switch (schema.type) {
    case "object": {
      return Object.fromEntries(
        choices(schema.required).map((key) => [
          key,
          initial(node(node(schema.properties)[key])),
        ])
      );
    }
    case "array": {
      return [];
    }
    case "boolean": {
      return false;
    }
    case "number":
    case "integer": {
      return isNumber(schema.minimum) ? Math.max(0, schema.minimum) : 0;
    }
    default: {
      return "";
    }
  }
};

export const isReference = (schema: Document): boolean =>
  words(schema.pattern).includes("[Ss][Ee][Cc][Rr][Ee][Tt]") ||
  schema.writeOnly === true ||
  [schema.allOf, schema.anyOf, schema.oneOf].some(
    (variants) =>
      Array.isArray(variants) &&
      variants.some((item) => isReference(node(item)))
  );

/** A draft cannot create a required credential. Existing groups still have editable siblings. */
export const requiresReference = (schema: Document): boolean => {
  if (isReference(schema)) {
    return true;
  }
  const fields = node(schema.properties);
  if (
    choices(schema.required).some((key) => requiresReference(node(fields[key])))
  ) {
    return true;
  }
  return (
    Array.isArray(schema.anyOf) && requiresReference(node(schema.anyOf[0]))
  );
};

export const openConnections = (
  panels: Pick<NonNullable<Host["panels"]>, "open">,
  worker: string
) => {
  panels.open({ pageId: "connect-accounts", context: { worker } });
};

export const referenceState = (value: JsonValue | undefined) => {
  const ref = words(value).toLowerCase();
  if (!ref) {
    return "No key yet";
  }
  if (ref.startsWith("env://") || ref.includes("${")) {
    return "Server key selected";
  }
  return ref.startsWith("secret://")
    ? "Key selected"
    : "Check the credential in Connections";
};

const isJson = (value: Document[string]): value is JsonValue => {
  if (
    value === null ||
    isString(value) ||
    isNumber(value) ||
    isBoolean(value)
  ) {
    return true;
  }
  return (
    (Array.isArray(value) || isObject(value)) &&
    Object.values(value).every(isJson)
  );
};
export const defaultValue = (schema: Document) =>
  isJson(schema.default) ? schema.default : undefined;

/** Missing setup can be valid in storage. A disabled switch or a zero limit is still a value. */
export const needsSetup = (schema: Document, value: JsonValue | undefined) =>
  schema["x-required-for-use"] === true &&
  (value === undefined ||
    value === null ||
    (isString(value) && value.trim() === "") ||
    (Array.isArray(value) && value.length === 0) ||
    (isObject(value) && Object.keys(value).length === 0));

export const missingLabels = (schema: Document | null, value: JsonValue) => {
  const current = objectValue(value);
  return Object.entries(node(schema?.properties)).flatMap(
    ([key, definition]) => {
      const field = node(definition);
      const stored = Object.hasOwn(current, key)
        ? current[key]
        : defaultValue(field);
      return needsSetup(field, stored)
        ? [words(field.title) || displayName(key)]
        : [];
    }
  );
};

/** Use the declared order once, keeping new or ungrouped fields accessible. */
export const sectionsOf = (schema: Document) => {
  const sections = schema["x-sections"];
  if (!Array.isArray(sections)) {
    return [];
  }
  const properties = node(schema.properties);
  const remaining = new Set(Object.keys(properties));
  const result = sections.flatMap((item) => {
    const section = node(item);
    const title = words(section.title).trim();
    if (!title) {
      return [];
    }
    const keys = choices(section.fields).filter((key) => remaining.delete(key));
    return keys.length ? [{ title, keys }] : [];
  });
  if (remaining.size > 0 && result.length > 0) {
    result.push({ title: "Other settings", keys: [...remaining] });
  }
  return result;
};

export const readOnlyValue = (value: JsonValue | undefined) => {
  if (isBoolean(value)) {
    return value ? "On" : "Off";
  }
  return isNumber(value) || (isString(value) && value !== "")
    ? String(value)
    : "Not set";
};

export const itemTitle = (schema: Document, value: JsonValue) => {
  const key = words(schema["x-item-title"]);
  const field = node(node(node(schema.items).properties)[key]);
  if (!key || field.type !== "string" || isReference(field)) {
    return "";
  }
  const title = words(objectValue(value)[key]).trim();
  return title.includes("${") || /^(?:secret|env):\/\//iu.test(title)
    ? ""
    : title;
};

export const sectionNeedsAttention = (
  schema: Document,
  keys: readonly string[],
  value: JsonValue | undefined,
  errors: ConfigFormProps["errors"]
) => {
  const stored = objectValue(value);
  const paths = [...(errors?.keys() ?? [])];
  return keys.some((key) => {
    const path = pointer([key]);
    const field = node(node(schema.properties)[key]);
    return (
      paths.some(
        (candidate) => candidate === path || candidate.startsWith(`${path}/`)
      ) ||
      needsSetup(
        field,
        Object.hasOwn(stored, key) ? stored[key] : defaultValue(field)
      )
    );
  });
};

/** Keep the saved choice visible even if the router is offline or a provider was removed. */
export const modelOptions = (
  models: ModelOption[] | null | undefined,
  stored: string
): ModelOption[] => {
  const options = models ?? [];
  return stored && !options.some((option) => option.id === stored)
    ? [...options, { id: stored, label: stored }]
    : options;
};
