// What a function's schema takes of a call as it was sent, and what it would leave out of it without a
// word. A call is followed the way the function's own codec reads it.
import { memoize } from "effect/Function";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaGetter from "effect/SchemaGetter";
import * as SchemaTransformation from "effect/SchemaTransformation";

import { losesIn } from "./taking-loses.ts";
import {
  handsOnAsIs,
  isEmpty,
  sentAs,
  takesAny,
  takesName,
  takesObjects,
  unfolded,
  written,
} from "./taking-schema.ts";
import type { Path } from "./taking-schema.ts";

export type Json = typeof Schema.Json.Type;

/** What the engine itself puts beside what a caller sent. */
const ENGINES_OWN = "_caller_worker_id";

/** What one step of a codec hands to the next: a call at first, then what was read of it. */
export type Handed = typeof Schema.Unknown.Type;

const jsonIn = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Unknown)
);
const isSameJson = Schema.toEquivalence(Schema.Unknown);

const readBy = (ast: SchemaAST.AST, sent: Handed) =>
  Schema.decodeUnknownOption(Schema.make<Schema.Codec<unknown, unknown>>(ast))(
    sent
  );

type JsonOf = (parts: readonly Schema.Top[]) => SchemaAST.Link | undefined;
const isJsonOf = Schema.is(
  Schema.declare((given): given is JsonOf => typeof given === "function")
);

/**
 * How an Option, a map or a set is written as JSON, with what it holds still to be read there. A
 * class is none: it is made of its fields once they are read.
 */
const containerOf = memoize((ast: SchemaAST.Declaration) => {
  const { annotations, typeParameters } = ast;
  const link = [annotations?.toCodecJson, annotations?.toCodec].find(
    isJsonOf
  )?.(typeParameters.map((type) => Schema.make(type)));
  if (
    typeParameters.length === 0 ||
    link === undefined ||
    !SchemaTransformation.isTransformation(link.transformation) ||
    link.transformation.encode === SchemaGetter.passthrough()
  ) {
    return null;
  }
  const any = Schema.Unknown.ast;
  return {
    held: link.to,
    write: Schema.decodeUnknownOption(
      Schema.make<Schema.Codec<Handed, Handed>>(
        SchemaAST.decodeTo(any, any, link.transformation.flip())
      )
    ),
  };
});

/** The same as `untakenBy`, of the schema itself, once what it is read from has read the call. */
const untakenIn = (
  taker: SchemaAST.AST,
  sent: Handed,
  at: Path
): readonly Path[] => {
  if (SchemaAST.isSuspend(taker)) {
    return untakenBy(taker.thunk(), sent, at);
  }
  if (SchemaAST.isUnion(taker)) {
    // The first member that can read it does, as Effect takes it.
    const reader = taker.types.find((type) =>
      Option.isSome(readBy(type, sent))
    );
    return reader === undefined ? [] : untakenBy(reader, sent, at);
  }
  if (SchemaAST.isArrays(taker) && Array.isArray(sent)) {
    const { elements, rest } = taker;
    // What follows the repeated part of a tuple is counted from its end.
    const tail = sent.length - Math.max(rest.length - 1, 0);
    return sent.flatMap((each: Handed, index) => {
      const type =
        elements[index] ?? (index < tail ? rest[0] : rest[index - tail + 1]);
      return type === undefined
        ? []
        : untakenBy(type, each, [...at, `[${index}]`]);
    });
  }
  if (SchemaAST.isDeclaration(taker)) {
    const container = containerOf(taker);
    return Option.match(container?.write(sent) ?? Option.none(), {
      onNone: () => [],
      onSome: (json) =>
        container === null ? [] : untakenBy(container.held, json, at),
    });
  }
  if (!SchemaAST.isObjects(taker)) {
    return [];
  }
  if (!Predicate.isObject(sent)) {
    // A struct without fields takes a text or a list as well, and says nothing of it.
    return at.length > 0 && isEmpty(taker) ? [at] : [];
  }
  return Object.entries(sent).flatMap(([name, value]) => {
    if (at.length === 0 && name === ENGINES_OWN) {
      return [];
    }
    // A field's own schema goes before a record's, and of those the last that has its name.
    const type =
      taker.propertySignatures.find((one) => one.name === name)?.type ??
      taker.indexSignatures.findLast((rule) => takesName(rule, name))?.type;
    return type === undefined
      ? [[...at, name]]
      : untakenBy(type, value, [...at, name]);
  });
};

/** What a step of a codec hands to the next one; nothing when it refuses, or has to wait for it. */
const handedBy = memoize(({ to, transformation }: SchemaAST.Link) =>
  SchemaTransformation.isTransformation(transformation)
    ? Schema.decodeUnknownOption(
        Schema.make<Schema.Codec<Handed, Handed>>(
          SchemaAST.decodeTo(to, Schema.Unknown.ast, transformation)
        )
      )
    : () => Option.none<Handed>()
);

/** Whether a step reads a text as the JSON it holds: then all of it was sent, on every level. */
const isReadAsJson = (text: Handed, read: Handed) =>
  Predicate.isString(text) &&
  Option.exists(jsonIn(text), (held) => isSameJson(held, read));

/**
 * The fields of a call that a schema leaves out without a word, inside lists and objects too. It
 * goes through the function's own codec step by step, so that nothing is left out between two of
 * them either.
 */
const untakenBy = (
  ast: SchemaAST.AST,
  sent: Handed,
  at: Path = []
): readonly Path[] => {
  let handed = sent;
  let isSame = true;
  // A step that makes something of the fields may hand them on beside it, for the next to leave
  // out: of such a one only what is in the fields counts. Not before a union, whose members are told
  // by their fields: which of them reads the call is known only here.
  const counted = (paths: readonly Path[], stage: SchemaAST.AST) =>
    isSame || SchemaAST.isUnion(unfolded(stage))
      ? paths
      : paths.filter((path) => path.length > at.length + 1);
  for (const link of (ast.encoding ?? []).toReversed()) {
    const untaken = counted(untakenBy(link.to, handed, at), link.to);
    const next = handedBy(link)(handed);
    if (untaken.length > 0 || Option.isNone(next)) {
      return untaken;
    }
    isSame = handsOnAsIs(link) || isReadAsJson(handed, next.value);
    handed = next.value;
  }
  return counted(untakenIn(ast, handed, at), ast);
};

/** The schemas a schema is made of, as it is sent. */
const partsOf = (ast: SchemaAST.AST): readonly SchemaAST.AST[] => {
  const sent = sentAs(ast);
  if (SchemaAST.isObjects(sent)) {
    return [...sent.propertySignatures, ...sent.indexSignatures].map(
      ({ type }) => type
    );
  }
  if (SchemaAST.isArrays(sent)) {
    return [...sent.elements, ...sent.rest];
  }
  if (SchemaAST.isUnion(sent)) {
    return sent.types;
  }
  return SchemaAST.isSuspend(sent) ? [sent.thunk()] : [];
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

/**
 * A union in which a struct without fields stands beside another member that takes an object: it
 * reads whatever the other would, and hands it on under the other's name.
 */
const cannotTell = (ast: SchemaAST.AST) => {
  const sent = sentAs(ast);
  return (
    SchemaAST.isUnion(sent) &&
    sent.types.some(takesAny) &&
    sent.types.filter(takesObjects).length > 1
  );
};

/** Why a field could be lost, and what to write instead. */
const INSTEAD = {
  described:
    "what stands there is the described of an asked, which only its describe function takes. Put its input there",
  ensured:
    "Schema.ArrayEnsure reads one alone as anything before it is one of the list. Write Schema.Union([one, Schema.Array(one)])",
  read: "what that part is read into takes no such field, or changes its name. Send the part as what it is read into, or read it as Schema.Json or a record of any names",
} as const;

/** What a contract takes, and what it leaves out of a call without a word. */
export const taking = <I>(struct: Schema.Codec<I, unknown>) => {
  const codec = Schema.toCodecJson(struct);
  if (has(codec.ast, cannotTell)) {
    throw new Error(
      "a struct without fields stands in a union beside another that takes an object: nothing tells which fields such a call may have. Give it a field that says which it is, such as kind: Schema.Literal(…)"
    );
  }
  const lost = losesIn(codec.ast);
  if (lost !== undefined) {
    throw new Error(
      `a call may have ${written(lost.at)}, and it could be lost without a word: ${INSTEAD[lost.why]}`
    );
  }
  return {
    codec,
    /** The call as it is sent, shown to callers as what the function takes; `check` may refuse it. */
    sent: (check: (call: Json) => string | true) =>
      Schema.Json.check(
        Schema.makeFilter(check, {
          representation: {
            id: "iii-effect/taking",
            payload: null,
            schemas: [Schema.toEncoded(codec).ast],
          },
          toJsonSchema: ({ schemas: [taken = {}] }) => taken,
        })
      ),
    /**
     * The fields of a call the codec has read that it left out. What was sent may hold more than JSON:
     * the SDK hands on a stream as an object of its own.
     */
    leftOut: (call: Handed): readonly Path[] => untakenBy(codec.ast, call),
    /** The fields of a call that the function does not take; none when it refuses the call anyway. */
    untaken: (call: Json): readonly Path[] =>
      Option.isNone(Schema.decodeUnknownOption(codec)(call))
        ? []
        : untakenBy(codec.ast, call),
  };
};
