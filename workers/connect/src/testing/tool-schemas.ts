// A service's published tool schemas, reduced to what a call must match (names, types, what is
// required, enums), and the check of a value against one. A snapshot is made by
// scripts/tool-schemas.ts from the server's own tools/list.
import * as Schema from "effect/Schema";

/** The part of JSON Schema the published lists use. */
export interface ToolSchema {
  readonly $defs?: Readonly<Record<string, ToolSchema>>;
  readonly $ref?: string;
  readonly additionalProperties?: boolean | ToolSchema;
  readonly enum?: readonly string[];
  readonly items?: ToolSchema;
  readonly properties?: Readonly<Record<string, ToolSchema>>;
  readonly required?: readonly string[];
  readonly type?: string | readonly string[];
}

export interface PublishedTool {
  readonly input: ToolSchema;
  readonly output?: ToolSchema;
}

/** The tools of one server, by name. */
export interface PublishedTools {
  readonly tools: Readonly<Record<string, PublishedTool>>;
  readonly url: string;
}

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));

const REF = "#/$defs/";

const TYPES = {
  array: isList,
  boolean: Schema.is(Schema.Boolean),
  integer: Schema.is(Schema.Int),
  null: Schema.is(Schema.Null),
  number: Schema.is(Schema.Finite),
  object: isObject,
  string: Schema.is(Schema.String),
};

const isKnown = (type: string): type is keyof typeof TYPES =>
  Object.hasOwn(TYPES, type);

const isType = (type: string, value: Json): boolean =>
  isKnown(type) && TYPES[type](value);

/** Where a value does not match its schema: places, never what is there. */
export const mismatches = (
  root: ToolSchema,
  value: Json,
  schema: ToolSchema = root,
  place = ""
): readonly string[] => {
  // An empty schema takes every value, an object with any fields included.
  if (Object.keys(schema).length === 0) {
    return [];
  }
  const here = place === "" ? "/" : place;
  if (schema.$ref !== undefined) {
    const target = root.$defs?.[schema.$ref.slice(REF.length)];
    return schema.$ref.startsWith(REF) && target !== undefined
      ? mismatches(root, value, target, place)
      : [`${here}: refers to no schema of the snapshot`];
  }
  const types = [schema.type ?? []].flat();
  if (types.length > 0 && !types.some((type) => isType(type, value))) {
    return [`${here}: is no ${types.join(" or ")}`];
  }
  if (
    schema.enum !== undefined &&
    !schema.enum.some((each) => each === value)
  ) {
    return [`${here}: is none of the values it may have`];
  }
  if (isList(value)) {
    const { items } = schema;
    return items === undefined
      ? []
      : value.flatMap((each, index) =>
          mismatches(root, each, items, `${place}/${index}`)
        );
  }
  return isObject(value) ? fieldMismatches(root, value, schema, place) : [];
};

const fieldMismatches = (
  root: ToolSchema,
  value: Readonly<Record<string, Json>>,
  schema: ToolSchema,
  place: string
): readonly string[] => {
  const known = schema.properties ?? {};
  const rest = schema.additionalProperties;
  const missing = (schema.required ?? []).flatMap((name) =>
    Object.hasOwn(value, name) ? [] : [`${place}/${name}: is missing`]
  );
  return [
    ...missing,
    ...Object.entries(value).flatMap(([name, each]) => {
      const at = `${place}/${name}`;
      const own = Object.hasOwn(known, name) ? known[name] : undefined;
      if (own !== undefined) {
        return mismatches(root, each, own, at);
      }
      if (rest === true) {
        return [];
      }
      // A server of typed messages takes no field it does not know, whether or not it says so.
      return rest === undefined || rest === false
        ? [`${at}: is no field of this tool`]
        : mismatches(root, each, rest, at);
    }),
  ];
};
