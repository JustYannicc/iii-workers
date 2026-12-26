// Whether a function can be handed an address, told from its schema. In a run the arguments are written
// down and looked at; in a chat a model picks them, and it may have read a stranger's text.
import { Option, Schema } from "effect";

import { saysOpened, saysPlace } from "./where.ts";

const Many = Schema.Record(Schema.String, Schema.Json);
const Some = Schema.Array(Schema.Json);
const NodeSchema = Schema.Struct({
  $defs: Schema.optionalKey(Many),
  $ref: Schema.optionalKey(Schema.String),
  additionalProperties: Schema.optionalKey(Schema.Json),
  allOf: Schema.optionalKey(Some),
  anyOf: Schema.optionalKey(Some),
  const: Schema.optionalKey(Schema.Json),
  definitions: Schema.optionalKey(Many),
  enum: Schema.optionalKey(Some),
  format: Schema.optionalKey(Schema.String),
  items: Schema.optionalKey(Schema.Json),
  oneOf: Schema.optionalKey(Some),
  patternProperties: Schema.optionalKey(Schema.Json),
  properties: Schema.optionalKey(Many),
  required: Schema.optionalKey(Schema.Array(Schema.String)),
  type: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
});
type Node = typeof NodeSchema.Type;
const readNode = Schema.decodeUnknownOption(NodeSchema);

const PLAIN = new Set(["boolean", "integer", "null", "number", "string"]);

/** An object lists all its fields, and none of them is an address by its name. */
const listsAll = ({
  additionalProperties,
  patternProperties,
  properties = {},
  required = [],
}: Node): boolean =>
  additionalProperties === false &&
  patternProperties === undefined &&
  Object.keys(properties).every(
    (name) => !saysOpened(name) && !saysPlace(name)
  ) &&
  required.every((name) => Object.hasOwn(properties, name));

/** A value that is no object and no list, and says what it is. */
const isPlain = (
  { $ref, const: only, enum: some }: Node,
  types: readonly string[],
  isEither: boolean
): boolean =>
  isEither ||
  only !== undefined ||
  some !== undefined ||
  $ref?.startsWith("#/") === true ||
  (types.length > 0 && types.every((one) => PLAIN.has(one)));

const holdsNone = (schema: Schema.Json): boolean => {
  const node = Option.getOrUndefined(readNode(schema));
  if (node === undefined || /ur[il]|host|ipv/u.test(node.format ?? "")) {
    return false;
  }
  const { allOf = [], anyOf = [], items, oneOf = [], properties, type } = node;
  const either = [...allOf, ...anyOf, ...oneOf];
  const inside = [
    ...either,
    ...Object.values(node.$defs ?? {}),
    ...Object.values(node.definitions ?? {}),
    ...Object.values(properties ?? {}),
    ...(items === undefined ? [] : [items]),
  ];
  if (!inside.every(holdsNone)) {
    return false;
  }
  const types = [type ?? []].flat();
  if (properties !== undefined || types.includes("object")) {
    return listsAll(node);
  }
  return types.includes("array")
    ? items !== undefined
    : isPlain(node, types, either.length > 0);
};

/**
 * Whether a function's schema lists every argument, however deep, and none of them is an address.
 * Whatever a schema leaves open counts as one: nobody looks at what a model puts there.
 */
export const takesNoAddress = (request: Schema.Json | undefined): boolean => {
  const node = Option.getOrUndefined(readNode(request));
  return (
    request !== undefined &&
    node?.properties !== undefined &&
    holdsNone(request)
  );
};
