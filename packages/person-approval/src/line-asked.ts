// What a function takes, held to what its caller sent and to what the person reads. A struct drops
// a field it does not know in silence, and something else happens than the caller, and the person,
// were told: here such a call is refused, by the field's path.
import * as Effect from "effect/Effect";
import { constUndefined } from "effect/Function";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { SHOWN, shown, started } from "./line-words.ts";
import type { Literal, Said } from "./line-words.ts";

/** The line of a call, from its input. */
export type LineOf<I> = (input: I) => Said;

/** How the line of a call begins that is refused whatever the person answers; why follows. */
export const REFUSED = "This will be refused: ";

type Json = typeof Schema.Json.Type;
const isList = Schema.is(Schema.Array(Schema.Json));
const isObject = Schema.is(Schema.Record(Schema.String, Schema.Json));
const jsonOf = Schema.decodeUnknownOption(Schema.Json);
const jsonSent = Schema.decodeUnknownSync(Schema.Json);

/** What the engine itself puts beside what a caller sent. */
const ENGINES_OWN = "_caller_worker_id";

/** Where a field stands in a call: `guests`, `[1]`, `role`. */
type Path = readonly string[];

/** The names an object of the call has, but for the engine's own beside them. */
const namesIn = (sent: Readonly<Record<string, Json>>, at: Path) =>
  Object.keys(sent).filter((name) => at.length > 0 || name !== ENGINES_OWN);

/** The fields of `sent` that are not in `kept`, inside lists and objects too. */
const missingFrom = (
  sent: Json,
  kept: Json | undefined,
  at: Path = []
): readonly Path[] => {
  if (isList(sent)) {
    return isList(kept)
      ? sent.flatMap((each, index) =>
          missingFrom(each, kept[index], [...at, `[${index}]`])
        )
      : [];
  }
  if (!isObject(sent) || !isObject(kept)) {
    return [];
  }
  return namesIn(sent, at).flatMap((name) =>
    Object.hasOwn(kept, name)
      ? missingFrom(sent[name] ?? null, kept[name], [...at, name])
      : [[...at, name]]
  );
};

/** A struct without fields, which takes any object, and hands on whatever is in it. */
const isEmpty = (ast: SchemaAST.AST) =>
  SchemaAST.isObjects(ast) &&
  ast.propertySignatures.length === 0 &&
  ast.indexSignatures.length === 0;

/** The schemas a schema is made of, and those it is sent as. */
const partsOf = (ast: SchemaAST.AST): readonly SchemaAST.AST[] => {
  const sentAs = (ast.encoding ?? []).map(({ to }) => to);
  if (SchemaAST.isObjects(ast)) {
    return [
      ...sentAs,
      ...ast.propertySignatures.map(({ type }) => type),
      ...ast.indexSignatures.map(({ type }) => type),
    ];
  }
  if (SchemaAST.isArrays(ast)) {
    return [...sentAs, ...ast.elements, ...ast.rest];
  }
  if (SchemaAST.isUnion(ast)) {
    return [...sentAs, ...ast.types];
  }
  return SchemaAST.isSuspend(ast) ? [...sentAs, ast.thunk()] : sentAs;
};

/** Whether any part of a schema, itself among them, is such a one. */
const has = (
  ast: SchemaAST.AST,
  such: (part: SchemaAST.AST) => boolean,
  seen = new Set<SchemaAST.AST>()
): boolean => {
  if (seen.has(ast)) {
    return false;
  }
  seen.add(ast);
  return such(ast) || partsOf(ast).some((part) => has(part, such, seen));
};

/** Whether a member of a union takes an object. */
const takesObjects = (ast: SchemaAST.AST) =>
  SchemaAST.isObjects(ast) ||
  SchemaAST.isDeclaration(ast) ||
  SchemaAST.isUnknown(ast) ||
  SchemaAST.isAny(ast) ||
  SchemaAST.isObjectKeyword(ast) ||
  SchemaAST.isSuspend(ast);

/**
 * A union in which nothing tells what a struct without fields was given: beside another member that
 * takes an object, or where which member it is shows only once it is decoded.
 */
const cannotTell = (ast: SchemaAST.AST) =>
  SchemaAST.isUnion(ast) &&
  ((ast.types.some(isEmpty) && ast.types.filter(takesObjects).length > 1) ||
    (has(ast, isEmpty) && has(ast, ({ encoding }) => encoding !== undefined)));

/** What stands in a call where a struct without fields does, which takes nothing. */
const inEmpty = (
  ast: SchemaAST.AST,
  sent: Json,
  at: Path = []
): readonly Path[] => {
  if (isEmpty(ast)) {
    if (isObject(sent)) {
      return namesIn(sent, at).map((name) => [...at, name]);
    }
    return at.length === 0 ? [] : [at];
  }
  if (SchemaAST.isSuspend(ast)) {
    return inEmpty(ast.thunk(), sent, at);
  }
  if (SchemaAST.isUnion(ast)) {
    const member = ast.types.find((type) => Schema.is(Schema.make(type))(sent));
    return member === undefined ? [] : inEmpty(member, sent, at);
  }
  if (SchemaAST.isArrays(ast) && isList(sent)) {
    return sent.flatMap((each, index) => {
      const type = ast.elements[index] ?? ast.rest[0];
      return type === undefined
        ? []
        : inEmpty(type, each, [...at, `[${index}]`]);
    });
  }
  if (!SchemaAST.isObjects(ast) || !isObject(sent)) {
    return [];
  }
  return Object.entries(sent).flatMap(([name, value]) => {
    const type =
      ast.propertySignatures.find((one) => one.name === name)?.type ??
      ast.indexSignatures[0]?.type;
    return type === undefined ? [] : inEmpty(type, value, [...at, name]);
  });
};

/** `guests[1].role` */
const written = (path: Path) => path.join(".").replaceAll(".[", "[");

/** A name a field could have, or a place in a list. */
const NAME = /^(?:[A-Za-z_]\w{0,39}|\[\d+\])$/u;

/** The same for a failure, which is kept in traces: any other name could be a person's words. */
const withoutWords = (path: Path) =>
  written(path.map((name) => (NAME.test(name) ? name : "…")));

/** Most fields a failure names. */
const MOST_NAMED = 5;

/** What a contract takes, and what it leaves out of a call without a word. */
const taking = <I>(struct: Schema.Codec<I, unknown>) => {
  const codec = Schema.toCodecJson(struct);
  if (has(codec.ast, cannotTell)) {
    throw new Error(
      "a struct without fields stands in a union with another that takes an object, or whose members are sent in another form: nothing tells which fields such a call may have. Give it a field that says which it is, such as kind: Schema.Literal(…)"
    );
  }
  const decoded = Schema.decodeUnknownOption(codec);
  const encoded = Schema.encodeUnknownOption(codec);
  const back = (input: I) => Option.flatMap(encoded(input), jsonOf);
  const sentAs = Schema.toEncoded(codec).ast;
  const hasEmpty = has(sentAs, isEmpty);
  // Its parts written out where they stand: a reference would point outside what is shown.
  const published = () => {
    const { definitions, schema } = Schema.toJsonSchemaDocument(struct, {
      referencePolicy: constUndefined,
    });
    return Object.keys(definitions).length === 0
      ? schema
      : { ...schema, $defs: definitions };
  };
  return {
    codec,
    /** The call as it is sent, shown to callers as what the function takes; `check` may refuse it. */
    sent: (check: (call: Json) => string | true) =>
      Schema.Json.check(
        Schema.makeFilter(check, {
          representation: { id: "person-approval/taking", payload: null },
          toJsonSchema: published,
        })
      ),
    /**
     * The fields of a call that the function does not take: those that are gone once its own codec
     * has read the call and written it again. None when the struct refuses the call anyway, and
     * undefined when the codec cannot write what it read, so nothing tells.
     */
    untaken: (call: Json): readonly Path[] | undefined =>
      Option.match(decoded(call), {
        onNone: () => [],
        onSome: (input) =>
          Option.match(back(input), {
            onNone: constUndefined,
            onSome: (kept) => [
              ...missingFrom(call, kept),
              ...(hasEmpty ? inEmpty(sentAs, call) : []),
            ],
          }),
      }),
  };
};

const UNTOLD =
  "which of its fields the function takes cannot be told, which is for its worker to repair";

/**
 * The input of a function that refuses a field it does not take, at any depth, by its path
 * (`guests[1].role`). A struct alone drops it in silence, and the call would do something else than
 * its caller was told; a struct without fields takes none. A part whose fields are the service's own
 * is open: `Schema.Json`, or a record. Throws where a schema leaves open which fields a call may have.
 */
export const takesOnly = <I>(struct: Schema.Codec<I, unknown>) => {
  const { codec, sent, untaken } = taking(struct);
  return sent((call) => {
    const paths = untaken(call);
    if (paths === undefined) {
      return UNTOLD;
    }
    const named = paths.slice(0, MOST_NAMED).map(withoutWords);
    return named.length === 0 || `it takes no field ${named.join(", ")}`;
  }).pipe(
    Schema.decodeTo(codec, SchemaTransformation.passthrough({ strict: false }))
  );
};

/** Why a call to describe will be refused for its fields, beside its input as it was read. */
const refusedFor = new WeakMap<object, string>();

const whyRefused = (paths: readonly Path[] | undefined) => {
  if (paths === undefined) {
    return UNTOLD;
  }
  const [path] = paths;
  return path === undefined
    ? undefined
    : `it takes no field ${started(written(path), 60)}`;
};

/** A reason in the worker's own words, which says something. */
type Reason<W extends string> = W extends "" ? never : Literal<W>;

/** The worker's own words, cut to what the gate shows. */
const clipped = (words: string) =>
  words.length <= SHOWN ? words : `${words.slice(0, SHOWN - 1)}…`;

/**
 * The input of a function that asks the person, and the line they read. The input refuses, before
 * anyone is asked, a field the function does not take (as `takesOnly`), what `wrong` says no
 * approval helps, and a call whose line cannot show the person all of it. The gate can ask for the
 * line of such a call too, so `described`, the input of the describe function, takes it, and `line`
 * then says that it will be refused, and why:
 *
 * ```ts
 * const invite = asked(Schema.Struct({ … }), inviteLine);
 * export const inviteGuest = defineFunction({ …, input: invite.input });
 * export const describeInvite = describeContract({ ...inviteGuest, input: invite.described });
 * implementDescription(describeInvite, invite.line);
 * ```
 *
 * `wrong` answers with words of the worker's own, never the caller's: the failure repeats them, and
 * a failure is kept in traces.
 */
export const asked = <I extends object, const W extends string = never>(
  struct: Schema.Codec<I, unknown>,
  lineOf: LineOf<I>,
  wrong?: (input: I) => (W & Reason<W>) | undefined
) => {
  const { codec, sent, untaken } = taking(struct);
  return {
    described: sent(() => true).pipe(
      Schema.decodeTo(Schema.declare(Schema.is(Schema.toType(struct))), {
        decode: SchemaGetter.transformEffect((call: Json) =>
          Schema.decodeUnknownEffect(codec)(call).pipe(
            Effect.tap((input) =>
              Effect.sync(() => {
                const why = whyRefused(untaken(call));
                if (why !== undefined) {
                  refusedFor.set(input, why);
                }
              })
            ),
            Effect.mapError(({ issue }) => issue)
          )
        ),
        encode: SchemaGetter.transformEffect((input: I) =>
          Schema.encodeEffect(codec)(input).pipe(
            Effect.map(jsonSent),
            Effect.mapError(({ issue }) => issue)
          )
        ),
      })
    ),
    input: takesOnly(struct).check(
      Schema.makeFilter(
        (input: I) =>
          wrong?.(input) ??
          (shown(lineOf(input)) !== undefined ||
            `the person could not read all of what it does in the ${SHOWN} characters they are shown: do less in one call, or let them do it themselves`)
      )
    ),
    line: (input: I): string => {
      const why = refusedFor.get(input) ?? wrong?.(input);
      return why === undefined
        ? (shown(lineOf(input)) ?? `${REFUSED}it is too much to show you whole`)
        : clipped(`${REFUSED}${why}`);
    },
  };
};
