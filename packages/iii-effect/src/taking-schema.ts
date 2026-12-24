// How a schema is read: what a part of it is sent as, and where that stands in a call.
import { memoize } from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaTransformation from "effect/SchemaTransformation";

/** Where a field stands in a call: `guests`, `[1]`, `role`. */
export type Path = readonly string[];

/** The schema itself, also where it is suspended, as one that contains itself has to be. */
export const unfolded = (ast: SchemaAST.AST): SchemaAST.AST =>
  SchemaAST.isSuspend(ast) ? unfolded(ast.thunk()) : ast;

/** What a schema is sent as: itself, or what it is read from. */
export const sentAs = (ast: SchemaAST.AST): SchemaAST.AST =>
  ast.encoding === undefined ? ast : sentAs(ast.encoding.at(-1)?.to ?? ast);

/** Whether a schema is a struct without fields, which takes any object and hands on what is in it. */
export const isEmpty = (ast: SchemaAST.AST) =>
  SchemaAST.isObjects(ast) &&
  ast.propertySignatures.length === 0 &&
  ast.indexSignatures.length === 0;

/** Whether a member of a union takes any object, with whatever is in it. */
export const takesAny = (ast: SchemaAST.AST) => isEmpty(sentAs(ast));

/** Whether a member of a union takes an object. */
export const takesObjects = (ast: SchemaAST.AST) => {
  const sent = sentAs(ast);
  return [
    SchemaAST.isObjects,
    SchemaAST.isDeclaration,
    SchemaAST.isUnknown,
    SchemaAST.isAny,
    SchemaAST.isObjectKeyword,
    SchemaAST.isSuspend,
  ].some((takes) => takes(sent));
};

/**
 * The step of `takesOnly` from any JSON to what its function takes, which refuses by itself what it
 * would leave out. It is told by this very object: a mark on the schema would go wherever that goes.
 */
export const REFUSES_UNTAKEN = new SchemaTransformation.Transformation(
  SchemaGetter.passthrough<typeof Schema.Json.Type>(),
  SchemaGetter.passthrough<typeof Schema.Json.Type>()
);

/** Whether a schema is an input of `takesOnly`, or of what is built on it. */
export const isTakesOnly = (ast: SchemaAST.AST) =>
  (ast.encoding ?? []).some(
    ({ transformation }) => transformation === REFUSES_UNTAKEN
  );

/**
 * The steps by which `described` reads a call, of every `asked`: they take fields that its function
 * does not, to say in the line that such a call will be refused.
 */
export const DESCRIBES = new WeakSet<object>();

/** Whether one step of a codec hands on what it read as it is. */
export const handsOnAsIs = ({ transformation }: SchemaAST.Link) =>
  transformation.decode === SchemaGetter.passthrough();

/** Reads the names of a record by one of its rules. */
const namesBy = memoize(({ parameter }: SchemaAST.IndexSignature) =>
  Schema.decodeUnknownOption(
    Schema.make<Schema.Codec<object>>(
      new SchemaAST.Objects(
        [],
        [new SchemaAST.IndexSignature(parameter, Schema.Null.ast)]
      )
    )
  )
);

/**
 * Whether a record's rule takes such a name and reads it as it is. One read as another, such as
 * `1.0` for the number 1, could be lost to that one.
 */
export const takesName = (rule: SchemaAST.IndexSignature, name: string) =>
  Option.exists(namesBy(rule)({ [name]: null }), (read) =>
    Object.hasOwn(read, name)
  );

/** `guests[1].role` */
export const written = (path: Path) => path.join(".").replaceAll(".[", "[");
