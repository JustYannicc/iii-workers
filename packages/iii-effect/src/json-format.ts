// The JSON Schema of a schema's JSON form, as the engine lists it.
import * as Schema from "effect/Schema";

export const isObjectNode = (node: unknown): node is Record<string, unknown> =>
  typeof node === "object" && node !== null;

/** "Anything but null": how Effect writes a struct without fields, with any annotations beside. */
const isEmptyStruct = (node: Record<string, unknown>) =>
  isObjectNode(node.not) &&
  Object.keys(node.not).length === 1 &&
  node.not.type === "null" &&
  !("type" in node) &&
  !("properties" in node);

/** JSON Schema of the JSON form of `schema`, in the shape `request_format` and `response_format` take. */
export const jsonFormat = (schema: Schema.Top): Record<string, unknown> => {
  const document = Schema.toJsonSchemaDocument(schema);
  // A struct without fields comes out as "anything but null", which iii's tools and the registry
  // read as untyped ("unknown"). Say what it is: an object, as iii's own workers write it.
  if (isEmptyStruct(document.schema)) {
    const { not: _anything, ...annotations } = document.schema;
    return { ...annotations, type: "object" };
  }
  const definitions =
    Object.keys(document.definitions).length > 0
      ? { $defs: document.definitions }
      : {};
  return { ...document.schema, ...definitions };
};
