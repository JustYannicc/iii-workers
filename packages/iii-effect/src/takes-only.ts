// What a function takes, held to what its caller sent. A struct drops a field it does not know in
// silence, and something else happens than the caller was told: here such a call is refused, by the
// field's path.
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

import { closeTo } from "./close-name.ts";
import { REFUSES_UNTAKEN, sentAs, unfolded, written } from "./taking-schema.ts";
import type { Path } from "./taking-schema.ts";
import { taking } from "./taking.ts";
import type { Handed } from "./taking.ts";

/** A name a field could have, or a place in a list. */
const NAME = /^(?:[A-Za-z_]\w{0,39}|\[\d+\])$/u;

/** The same for a failure, which is kept in traces: any other name could be a person's words. */
const withoutWords = (path: Path) =>
  written(path.map((name) => (NAME.test(name) ? name : "…")));

/** Most fields a failure names. */
const MOST_NAMED = 5;

/** A schema as it is sent, each member of a union for itself. */
const membersOf = (ast: SchemaAST.AST): readonly SchemaAST.AST[] => {
  const sent = unfolded(sentAs(unfolded(ast)));
  return SchemaAST.isUnion(sent) ? sent.types.flatMap(membersOf) : [sent];
};

/** What takes the value under one name of an object, or at one place of a list. */
const within = (ast: SchemaAST.AST, name: string): readonly SchemaAST.AST[] =>
  membersOf(ast).flatMap((one) => {
    if (SchemaAST.isObjects(one)) {
      const { indexSignatures, propertySignatures } = one;
      const own = propertySignatures.find((each) => each.name === name);
      return own === undefined
        ? indexSignatures.map(({ type }) => type)
        : [own.type];
    }
    return SchemaAST.isArrays(one) ? [...one.elements, ...one.rest] : [];
  });

/** What was sent under one name or at one place; undefined where nothing was. */
const sentUnder = (value: Handed, name: string): Handed => {
  const key = Array.isArray(value) ? name.slice(1, -1) : name;
  return Predicate.isObjectOrArray(value)
    ? Object.entries(value).find(([one]) => one === key)?.[1]
    : undefined;
};

/** The field meant by the last name of a path: one the function takes there and the call leaves out. */
const meantBy = (ast: SchemaAST.AST, call: Handed, path: Path) => {
  const sent = path.at(-1) ?? "";
  let given = call;
  let takers = membersOf(ast);
  for (const name of path.slice(0, -1)) {
    given = sentUnder(given, name);
    takers = takers.flatMap((one) => within(one, name)).flatMap(membersOf);
  }
  const taken = takers
    .filter(SchemaAST.isObjects)
    .flatMap(({ propertySignatures }) => propertySignatures)
    .map(({ name }) => String(name))
    .filter((name) => name !== sent && sentUnder(given, name) === undefined);
  return closeTo(sent, [...new Set(taken)]);
};

/**
 * Why a call is refused that has those fields too many; undefined when it has none. By the words
 * "unknown field" iii's harness knows that a model's arguments were wrong, and shows it the schema.
 */
const refusal = (
  ast: SchemaAST.AST,
  call: Handed,
  untaken: readonly Path[]
): string | undefined => {
  // The call itself, where the function takes no field: a text or a list, which holds none by name.
  if (untaken.some((path) => path.length === 0)) {
    return "it takes no text and no list, only an object without fields";
  }
  const named = untaken.slice(0, MOST_NAMED).map((path) => {
    const meant = meantBy(ast, call, path);
    return meant === undefined
      ? withoutWords(path)
      : `${withoutWords(path)} (did you mean ${meant}?)`;
  });
  return named.length === 0 ? undefined : `unknown field ${named.join(", ")}`;
};

/**
 * The input of a function that refuses a field it does not take, at any depth, by its path
 * (`guests[1].role`), with the field that was meant where only one is close. A struct alone drops it
 * in silence, and the call would do something else than its caller was told; a struct without fields
 * takes none. A part whose fields are the service's own is open: `Schema.Json`, or a record. Throws
 * where a schema leaves open which fields a call may have.
 */
export const takesOnly = <I>(struct: Schema.Codec<I, unknown>) => {
  const { codec, sent, untaken } = taking(struct);
  return sent((call) => refusal(codec.ast, call, untaken(call)) ?? true).pipe(
    Schema.decodeTo(codec, REFUSES_UNTAKEN)
  );
};

/**
 * Why a call that a schema has read is refused all the same: it left out a field, named as
 * `takesOnly` does. Undefined when it left out none. Throws where `takesOnly` does.
 */
export const strayIn = <I>(struct: Schema.Codec<I, unknown>) => {
  const { codec, leftOut } = taking(struct);
  return (call: Handed) => refusal(codec.ast, call, leftOut(call));
};
