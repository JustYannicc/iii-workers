// Google's discovery documents of the Google Health API, as checked in under discovery/, read for
// the tests: their methods with the paths, scopes and parameters each takes, and a walk of a value
// against one of their schemas that names every field the document does not have.
import { readFile } from "node:fs/promises";

import { Option, Predicate, Schema } from "effect";

export type Version = "v4" | "v4beta";

interface Property {
  readonly $ref?: string | undefined;
  readonly type?: string | undefined;
  readonly format?: string | undefined;
  readonly enum?: readonly string[] | undefined;
  readonly items?: Property | undefined;
  readonly properties?: Readonly<Record<string, Property>> | undefined;
  readonly description?: string | undefined;
}

const PropertySchema: Schema.Codec<Property> = Schema.Struct({
  $ref: Schema.optional(Schema.String),
  description: Schema.optional(Schema.String),
  enum: Schema.optional(Schema.Array(Schema.String)),
  format: Schema.optional(Schema.String),
  items: Schema.optional(Schema.suspend(() => PropertySchema)),
  properties: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => PropertySchema)
    )
  ),
  type: Schema.optional(Schema.String),
});

const Ref = Schema.Struct({ $ref: Schema.String });

const MethodSchema = Schema.Struct({
  flatPath: Schema.String,
  httpMethod: Schema.String,
  id: Schema.String,
  parameters: Schema.optional(Schema.Record(Schema.String, PropertySchema)),
  request: Schema.optional(Ref),
  response: Schema.optional(Ref),
  scopes: Schema.optional(Schema.Array(Schema.String)),
});
type Method = typeof MethodSchema.Type;

interface Resource {
  readonly methods?: Readonly<Record<string, Method>> | undefined;
  readonly resources?: Readonly<Record<string, Resource>> | undefined;
}

const ResourceSchema: Schema.Codec<Resource> = Schema.Struct({
  methods: Schema.optional(Schema.Record(Schema.String, MethodSchema)),
  resources: Schema.optional(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => ResourceSchema)
    )
  ),
});

const DiscoverySchema = Schema.Struct({
  auth: Schema.Struct({
    oauth2: Schema.Struct({
      scopes: Schema.Record(
        Schema.String,
        Schema.Struct({ description: Schema.String })
      ),
    }),
  }),
  resources: Schema.Record(Schema.String, ResourceSchema),
  revision: Schema.String,
  schemas: Schema.Record(Schema.String, PropertySchema),
});
export type Discovery = typeof DiscoverySchema.Type;

export const discovery = async (version: Version): Promise<Discovery> =>
  Schema.decodeUnknownSync(Schema.fromJsonString(DiscoverySchema))(
    await readFile(
      new URL(`../discovery/${version}.json`, import.meta.url),
      "utf-8"
    )
  );

const walked = new WeakMap<Discovery, Method[]>();

/** Every method of a document, walked once per document. */
export const methodsOf = (doc: Discovery): Method[] => {
  const known = walked.get(doc);
  if (known !== undefined) {
    return known;
  }
  const found: Method[] = [];
  const walk = (resources: Readonly<Record<string, Resource>>) => {
    for (const resource of Object.values(resources)) {
      found.push(...Object.values(resource.methods ?? {}));
      walk(resource.resources ?? {});
    }
  };
  walk(doc.resources);
  walked.set(doc, found);
  return found;
};

const pathPattern = (flatPath: string) =>
  new RegExp(
    `^/${flatPath
      .replaceAll(/[.*+?^$()|[\]\\]/gu, String.raw`\$&`)
      .replaceAll(/\{[^}]+\}/gu, "[^/:]+")}$`,
    "u"
  );

/** The method a request goes to: its HTTP method and its path, which starts with the version. */
export const methodFor = (
  doc: Discovery,
  httpMethod: string,
  path: string
): Method | undefined =>
  methodsOf(doc).find(
    (each) =>
      each.httpMethod === httpMethod && pathPattern(each.flatPath).test(path)
  );

/** The fields of a schema that are data types, as their descriptions say. */
export const dataTypeFields = (doc: Discovery, schema: string) =>
  Object.entries(doc.schemas[schema]?.properties ?? {})
    .filter(([, property]) =>
      (property.description ?? "").includes("data type collection")
    )
    .map(([name]) => name);

/** The names of a schema's fields. */
export const fieldsOf = (doc: Discovery, schema: string) =>
  Object.keys(doc.schemas[schema]?.properties ?? {});

const asList = Schema.decodeUnknownOption(Schema.Array(Schema.Json));
const asObject = Schema.decodeUnknownOption(Schema.JsonObject);

/** Whether a scalar is written as its type and format say: an int64 as a string of digits, a
 * double as a number, a time and a duration as Google writes them. Undefined when it is. */
const scalarProblem = (
  property: Property,
  inner: Schema.Json | undefined
): string | undefined => {
  const { format, type } = property;
  if (type === "string") {
    if (!Predicate.isString(inner)) {
      return `not a string (${format ?? "string"})`;
    }
    if (format === "int64" && !/^-?\d+$/u.test(inner)) {
      return "not an int64 written as digits";
    }
    if (format === "google-duration" && !/^-?\d+(?:\.\d+)?s$/u.test(inner)) {
      return "not a duration in seconds";
    }
    if (format === "google-datetime" && Number.isNaN(Date.parse(inner))) {
      return "not a time";
    }
    return undefined;
  }
  if (type === "number") {
    return Predicate.isNumber(inner) && Number.isFinite(inner)
      ? undefined
      : `not a number (${format ?? "number"})`;
  }
  if (type === "integer") {
    return Predicate.isNumber(inner) && Number.isInteger(inner)
      ? undefined
      : `not an integer (${format ?? "integer"})`;
  }
  if (type === "boolean") {
    return Predicate.isBoolean(inner) ? undefined : "not a boolean";
  }
  return undefined;
};

/** Every place where a JSON value has a field, an enum value, or a scalar of a type or format,
 * its schema does not. */
export const strayFields = (
  doc: Discovery,
  schema: string,
  value: Schema.Json | undefined
): string[] => {
  const stray: string[] = [];
  const check = (
    property: Property | undefined,
    inner: Schema.Json | undefined,
    at: string
  ) => {
    const resolved =
      property?.$ref === undefined ? property : doc.schemas[property.$ref];
    if (resolved === undefined) {
      stray.push(`${at}: no schema`);
      return;
    }
    if (resolved.type === "array") {
      const list = asList(inner);
      if (Option.isNone(list)) {
        stray.push(`${at}: not a list`);
        return;
      }
      for (const [index, each] of list.value.entries()) {
        check(resolved.items, each, `${at}[${index}]`);
      }
      return;
    }
    const { properties } = resolved;
    if (properties !== undefined) {
      const object = asObject(inner);
      if (Option.isNone(object)) {
        stray.push(`${at}: not an object`);
        return;
      }
      for (const [key, each] of Object.entries(object.value)) {
        const known = properties[key];
        if (known === undefined) {
          stray.push(`${at}.${key}`);
        } else {
          check(known, each, `${at}.${key}`);
        }
      }
      return;
    }
    if (
      resolved.enum !== undefined &&
      Predicate.isString(inner) &&
      !resolved.enum.includes(inner)
    ) {
      stray.push(`${at} = ${inner}`);
    }
    const problem = scalarProblem(resolved, inner);
    if (problem !== undefined) {
      stray.push(`${at}: ${problem}`);
    }
  };
  check({ $ref: schema }, value, schema);
  return stray;
};
