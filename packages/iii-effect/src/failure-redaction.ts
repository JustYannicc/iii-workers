// How a schema-shaped failure is reduced to the fields safe to put on the wire.
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

import type { AnySpec } from "./contract.ts";
import { isSafeFailureCode, isSafeFailureId } from "./failure-identifiers.ts";

const PUBLIC_IN_REDACTED_FAILURE = "iii-effect:public-in-redacted-failure";
const OMIT = Symbol("omit redacted failure field");
type RedactedField = Schema.Json | typeof OMIT;
type JsonRecord = Record<string, Schema.Json>;

const JsonRecordSchema = Schema.Record(Schema.String, Schema.Json);
const isJsonRecord = Schema.is(JsonRecordSchema);

/** Mark one scalar failure field as safe to include in a redacted envelope. */
export const publicInRedactedFailure = <S extends Schema.Top>(schema: S) =>
  schema.annotate({ [PUBLIC_IN_REDACTED_FAILURE]: true });

const typeAst = (input: SchemaAST.AST): SchemaAST.AST => {
  let ast = input;
  while (SchemaAST.isDeclaration(ast)) {
    const [onlyType] = ast.typeParameters;
    if (ast.typeParameters.length !== 1 || onlyType === undefined) {
      break;
    }
    ast = onlyType;
  }
  return ast;
};

const literalSchema = (input: SchemaAST.AST): boolean => {
  const ast = typeAst(input);
  return (
    SchemaAST.isLiteral(ast) ||
    (SchemaAST.isUnion(ast) &&
      ast.types.length > 0 &&
      ast.types.every((each) => SchemaAST.isLiteral(typeAst(each))))
  );
};

const literalValue = (input: SchemaAST.AST, value: Schema.Json): boolean => {
  const ast = typeAst(input);
  if (SchemaAST.isLiteral(ast)) {
    return Object.is(ast.literal, value);
  }
  return (
    SchemaAST.isUnion(ast) &&
    ast.types.some((each) => literalValue(each, value))
  );
};

const branchForTag = (
  input: SchemaAST.AST,
  value: Schema.Json
): SchemaAST.AST | undefined => {
  const union = typeAst(input);
  const record = isJsonRecord(value) ? value : undefined;
  if (
    !SchemaAST.isUnion(union) ||
    record === undefined ||
    !Schema.is(Schema.String)(record._tag)
  ) {
    return undefined;
  }
  const { _tag } = record;
  return union.types.find((member) => {
    const object = typeAst(member);
    if (!SchemaAST.isObjects(object)) {
      return false;
    }
    const tag = object.propertySignatures.find(
      (property) => property.name === "_tag"
    );
    return tag !== undefined && literalValue(tag.type, _tag);
  });
};

type RedactValue = (
  input: SchemaAST.AST,
  value: Schema.Json,
  key?: string
) => RedactedField;

const hasLiteralTag = (input: SchemaAST.AST, expected: string): boolean => {
  const ast = typeAst(input);
  if (!SchemaAST.isObjects(ast)) {
    return false;
  }
  const tag = ast.propertySignatures.find(
    (property) => property.name === "_tag"
  );
  if (tag === undefined) {
    return false;
  }
  const tagType = typeAst(tag.type);
  return SchemaAST.isLiteral(tagType) && tagType.literal === expected;
};

const redactObject = (
  ast: SchemaAST.Objects,
  value: JsonRecord,
  redact: RedactValue,
  callFailedRoot: boolean
): RedactedField => {
  const safe: JsonRecord = {};
  for (const property of ast.propertySignatures) {
    if (
      !Schema.is(Schema.String)(property.name) ||
      !Object.hasOwn(value, property.name)
    ) {
      continue;
    }
    const childValue = value[property.name];
    if (childValue === undefined) {
      continue;
    }
    if (
      property.name === "_tag" &&
      literalSchema(property.type) &&
      literalValue(property.type, childValue)
    ) {
      safe[property.name] = childValue;
      continue;
    }
    if (
      callFailedRoot &&
      property.name === "code" &&
      isSafeFailureCode(childValue)
    ) {
      safe[property.name] = childValue;
      continue;
    }
    const child = redact(property.type, childValue, property.name);
    if (child !== OMIT) {
      safe[property.name] = child;
    }
  }
  return Object.keys(safe).length === 0 ? OMIT : safe;
};

const redactValue = (
  input: SchemaAST.AST,
  value: Schema.Json,
  key?: string
): RedactedField => {
  const selected = branchForTag(input, value) ?? input;
  const ast = typeAst(selected);
  if (SchemaAST.isObjects(ast) && isJsonRecord(value)) {
    return redactObject(
      ast,
      value,
      redactValue,
      key === undefined && hasLiteralTag(ast, "CallFailed")
    );
  }
  if (literalSchema(ast)) {
    return literalValue(ast, value) ? value : OMIT;
  }
  if (SchemaAST.resolve(selected)?.[PUBLIC_IN_REDACTED_FAILURE] !== true) {
    return OMIT;
  }
  if (ast._tag === "Number") {
    return Schema.is(Schema.Finite)(value) ? value : OMIT;
  }
  if (ast._tag === "Boolean") {
    return Schema.is(Schema.Boolean)(value) ? value : OMIT;
  }
  if (
    ast._tag === "String" &&
    key !== undefined &&
    (key === "id" || key.endsWith("_id")) &&
    isSafeFailureId(value)
  ) {
    return value;
  }
  return OMIT;
};

/** Removes fields outside the approved classes before the envelope is serialized. */
export const redactedFailureFields = (
  spec: AnySpec,
  encoded: Schema.Json
): Schema.JsonObject => {
  const safe =
    spec.json.error === undefined
      ? OMIT
      : redactValue(spec.json.error.ast, encoded);
  const record: JsonRecord = {};
  if (safe !== OMIT && isJsonRecord(safe)) {
    for (const [key, value] of Object.entries(safe)) {
      if (value !== undefined) {
        record[key] = value;
      }
    }
  }
  const rawTag = record._tag;
  const parsedTag = Option.getOrUndefined(
    Schema.decodeUnknownOption(Schema.String)(rawTag)
  );
  const tag = isSafeFailureCode(parsedTag) ? parsedTag : "Failure";
  record._tag = tag;
  return record;
};

/** Whether every required encoded object field survived the redaction walk. */
export const hasRequiredRedactedFields = (
  input: SchemaAST.AST,
  value: Schema.Json
): boolean => {
  const check = (schema: SchemaAST.AST, encoded: Schema.Json): boolean => {
    let ast = typeAst(SchemaAST.toEncoded(schema));
    if (SchemaAST.isUnion(ast)) {
      const branch = branchForTag(ast, encoded);
      if (branch === undefined) {
        return !ast.types.some((member) =>
          SchemaAST.isObjects(typeAst(SchemaAST.toEncoded(member)))
        );
      }
      ast = typeAst(SchemaAST.toEncoded(branch));
    }
    if (!SchemaAST.isObjects(ast)) {
      return true;
    }
    if (!isJsonRecord(encoded)) {
      return false;
    }
    for (const property of ast.propertySignatures) {
      if (!Schema.is(Schema.String)(property.name)) {
        continue;
      }
      const hasValue = Object.hasOwn(encoded, property.name);
      const encodedType = SchemaAST.toEncoded(property.type);
      const optional =
        SchemaAST.isOptional(property.type) &&
        SchemaAST.isOptional(encodedType);
      if (!hasValue) {
        if (optional) {
          continue;
        }
        return false;
      }
      const field = encoded[property.name];
      if (field === undefined || !check(property.type, field)) {
        return false;
      }
    }
    return true;
  };

  try {
    return check(input, value);
  } catch {
    return false;
  }
};
