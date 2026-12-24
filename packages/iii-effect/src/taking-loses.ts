// Where a schema reads a part of a call into less than it is sent as: Schema.Json, a record or a wider
// struct, read into a struct that names its own fields. What that one does not name is lost between
// the two, and nothing the call holds tells of it.
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";

import {
  DESCRIBES,
  handsOnAsIs,
  isEmpty,
  REFUSES_UNTAKEN,
  sentAs,
  takesName,
  takesObjects,
  unfolded,
} from "./taking-schema.ts";
import type { Path } from "./taking-schema.ts";

/** What a step hands on: a class with the fields of the struct it is made from. */
const handedOn = (ast: SchemaAST.AST): SchemaAST.AST => {
  const one = unfolded(ast);
  const made = SchemaAST.isDeclaration(one) ? one.encoding?.[0]?.to : undefined;
  return made !== undefined && SchemaAST.isObjects(made) ? made : one;
};

/** What only something open takes. */
const ANYTHING = { "a field nobody names": [{}] };

/** Whether what a schema hands on may have any field, such as Schema.Json; a class has its own. */
const isOpen = (ast: SchemaAST.AST) =>
  [SchemaAST.isUnknown, SchemaAST.isAny, SchemaAST.isObjectKeyword].some((is) =>
    is(ast)
  ) ||
  isEmpty(ast) ||
  (SchemaAST.isDeclaration(ast) &&
    Schema.is(Schema.make(SchemaAST.toType(ast)))(ANYTHING));

/** Two steps of one codec: what the first hands on, and what the second takes. */
interface Step {
  readonly at: Path;
  readonly given: SchemaAST.AST;
  /** Whether the first hands on what it read as it is; else a field may have another name. */
  readonly isSame: boolean;
  readonly taker: SchemaAST.AST;
}

const nameOf = ({ name }: SchemaAST.PropertySignature) => String(name);

/** What is held against what in two steps, further in; or where the second takes less. */
type Found = { readonly lost: Path } | { readonly steps: readonly Step[] };

const NOTHING: Found = { steps: [] };

const inArrays = (step: Step, taker: SchemaAST.Arrays): Found => {
  const { given } = step;
  const { elements, rest } = taker;
  const open = isOpen(given) ? given : undefined;
  const array = SchemaAST.isArrays(given) ? given : undefined;
  const pairs = [
    ...elements.map((type, index) => ({
      given: open ?? array?.elements[index] ?? array?.rest[0],
      type,
    })),
    ...rest.flatMap((type) =>
      open === undefined
        ? [
            ...(array?.elements.slice(elements.length) ?? []),
            ...(array?.rest ?? []),
          ].map((each) => ({ given: each, type }))
        : [{ given: open, type }]
    ),
  ];
  return {
    steps: pairs.flatMap(({ given: each, type }) =>
      each === undefined
        ? []
        : [
            {
              ...step,
              at: [...step.at, "[]"],
              given: each,
              taker: sentAs(type),
            },
          ]
    ),
  };
};

const inObjects = (step: Step, taker: SchemaAST.Objects): Found => {
  const { at, given, isSame } = step;
  const into = (name: string, each: SchemaAST.AST, type: SchemaAST.AST) => ({
    ...step,
    at: [...at, name],
    given: each,
    taker: sentAs(type),
  });
  const any = taker.indexSignatures.findLast(({ parameter }) => {
    const name = sentAs(parameter);
    return SchemaAST.isString(name) && name.checks === undefined;
  });
  if (isOpen(given)) {
    return any === undefined
      ? { lost: [...at, "*"] }
      : {
          steps: [
            ...taker.propertySignatures.map((one) =>
              into(nameOf(one), given, one.type)
            ),
            ...taker.indexSignatures.map(({ type }) => into("*", given, type)),
          ],
        };
  }
  if (!SchemaAST.isObjects(given)) {
    return NOTHING;
  }
  const named = new Map(
    taker.propertySignatures.map((one) => [nameOf(one), one.type])
  );
  const steps: Step[] = [];
  const left: string[] = [];
  for (const one of given.propertySignatures) {
    const name = nameOf(one);
    const type =
      named.get(name) ??
      taker.indexSignatures.findLast((rule) => takesName(rule, name))?.type;
    if (type === undefined) {
      left.push(name);
    } else {
      steps.push(into(name, one.type, type));
    }
    named.delete(name);
  }
  // A field that is called otherwise from here on is still there.
  const renamed = isSame ? 0 : named.size;
  const [lost] = left.slice(renamed);
  if (lost !== undefined) {
    return { lost: [...at, lost] };
  }
  for (const { parameter, type } of given.indexSignatures) {
    const same =
      taker.indexSignatures.findLast((one) => one.parameter === parameter) ??
      any;
    if (same === undefined) {
      return { lost: [...at, "*"] };
    }
    steps.push(
      into("*", type, same.type),
      // Such a name can be that of a field too.
      ...taker.propertySignatures.map((one) =>
        into(nameOf(one), type, one.type)
      )
    );
  }
  return { steps };
};

/** The values a schema can have when they are few, such as the kind of a union's member. */
const valuesOf = (ast: SchemaAST.AST): readonly unknown[] | undefined => {
  const one = unfolded(ast);
  if (SchemaAST.isLiteral(one)) {
    return [one.literal];
  }
  const all = SchemaAST.isUnion(one) ? one.types.map(valuesOf) : [undefined];
  return all.includes(undefined)
    ? undefined
    : all.flatMap((values) => values ?? []);
};

/** Whether a member cannot read what is handed on, since a field of both never holds the same. */
const cannotRead = (given: SchemaAST.AST, taker: SchemaAST.AST) =>
  SchemaAST.isObjects(given) &&
  SchemaAST.isObjects(taker) &&
  taker.propertySignatures.some(({ name, type }) => {
    const theirs = given.propertySignatures.find((one) => one.name === name);
    const [mine, other] = [
      valuesOf(sentAs(type)),
      theirs && valuesOf(theirs.type),
    ];
    return (
      mine !== undefined &&
      other !== undefined &&
      !mine.some((value) => other.includes(value))
    );
  });

const inUnion = (step: Step, taker: SchemaAST.Union): Found => {
  const { given } = step;
  if (!step.isSame) {
    // What a step written by hand made of it, another member may read: that is seen in each call.
    return NOTHING;
  }
  const members = taker.types.map((type) => unfolded(sentAs(type)));
  // What is handed on as this member itself has it gets no further than it.
  const own = members.indexOf(given);
  return {
    steps: members
      .slice(0, own === -1 ? members.length : own + 1)
      .filter((member) =>
        SchemaAST.isArrays(given)
          ? SchemaAST.isArrays(member)
          : takesObjects(member) ||
            (isOpen(given) && SchemaAST.isArrays(member))
      )
      .filter((member) => !cannotRead(given, member))
      .map((member) => ({ ...step, taker: member })),
  };
};

const lookInto = (step: Step): Found => {
  const { given, taker } = step;
  if (SchemaAST.isUnion(given)) {
    return { steps: given.types.map((type) => ({ ...step, given: type })) };
  }
  if (SchemaAST.isUnion(taker)) {
    return inUnion(step, taker);
  }
  if (SchemaAST.isArrays(taker)) {
    return inArrays(step, taker);
  }
  if (SchemaAST.isDeclaration(taker) && SchemaAST.isDeclaration(given)) {
    // From one Option, map or set to the next: what each of them holds.
    return {
      steps: taker.typeParameters.flatMap((type, index) => {
        const held = given.typeParameters[index];
        return held === undefined
          ? []
          : [{ ...step, given: held, taker: sentAs(type) }];
      }),
    };
  }
  return SchemaAST.isObjects(taker) ? inObjects(step, taker) : NOTHING;
};

type Seen = Map<SchemaAST.AST, Set<SchemaAST.AST>>;

const lostBetween = (step: Step, seen: Seen): Path | undefined => {
  const given = handedOn(step.given);
  const taker = unfolded(step.taker);
  const before = seen.get(given) ?? new Set();
  if (before.has(taker)) {
    return undefined;
  }
  seen.set(given, before.add(taker));
  const found = lookInto({ ...step, given, taker });
  if ("lost" in found) {
    return found.lost;
  }
  for (const each of found.steps) {
    const lost = lostBetween(each, seen);
    if (lost !== undefined) {
      return lost;
    }
  }
  return undefined;
};

/** The steps by which a part itself is read, from what is sent on. */
const stepsOf = (ast: SchemaAST.AST, at: Path): readonly Step[] =>
  (ast.encoding ?? []).flatMap((link, index, links) => {
    const next = links[index - 1]?.to;
    // An input of `takesOnly` inside another loses nothing, though it is sent as any JSON.
    return link.transformation === REFUSES_UNTAKEN
      ? []
      : [
          {
            at,
            given: link.to,
            isSame: handsOnAsIs(link),
            taker: next === undefined ? ast : sentAs(next),
          },
        ];
  });

/** Whether a record reads a name as another, so that two that are sent can become one. */
const changesNames = (ast: SchemaAST.AST): boolean =>
  ast.encoding !== undefined ||
  (SchemaAST.isUnion(ast) && ast.types.some(changesNames));

/** The parts of a schema further in, and what it itself is read from. */
export const partsAt = (ast: SchemaAST.AST, at: Path) => {
  const part = (type: SchemaAST.AST, name?: string) => ({
    ast: type,
    at: name === undefined ? at : [...at, name],
  });
  const read = (ast.encoding ?? []).map(({ to }) => part(to));
  if (SchemaAST.isObjects(ast)) {
    return [
      ...read,
      ...ast.propertySignatures.map((one) => part(one.type, nameOf(one))),
      ...ast.indexSignatures.map(({ type }) => part(type, "*")),
    ];
  }
  if (SchemaAST.isArrays(ast)) {
    return [
      ...read,
      ...[...ast.elements, ...ast.rest].map((type) => part(type, "[]")),
    ];
  }
  if (SchemaAST.isUnion(ast)) {
    return [...read, ...ast.types.map((type) => part(type))];
  }
  if (SchemaAST.isDeclaration(ast)) {
    // What an Option, a map or a set holds is read by itself.
    return [...read, ...ast.typeParameters.map((type) => part(type))];
  }
  return SchemaAST.isSuspend(ast) ? [...read, part(ast.thunk())] : read;
};

/** Schema.ArrayEnsure: a list that is read from one alone, taken for anything, or from many. */
const isEnsured = (ast: SchemaAST.AST) =>
  SchemaAST.isArrays(ast) &&
  (ast.encoding ?? []).some(
    ({ to }) =>
      SchemaAST.isUnion(to) &&
      to.types.some(
        (type) =>
          SchemaAST.isArrays(type) &&
          type.elements.some(SchemaAST.isUnknown) &&
          type.encoding !== undefined
      )
  );

interface Loss {
  /** `*` for a field of any name. */
  readonly at: Path;
  readonly why: "described" | "ensured" | "read";
}

/** What one part of a schema leaves out between the steps by which it is read. */
const lossAt = (ast: SchemaAST.AST, at: Path): Loss | undefined => {
  if (
    (ast.encoding ?? []).some(({ transformation }) =>
      DESCRIBES.has(transformation.decode)
    )
  ) {
    return { at: [...at, "*"], why: "described" };
  }
  if (
    SchemaAST.isObjects(ast) &&
    ast.indexSignatures.some(({ parameter }) => changesNames(parameter))
  ) {
    return { at: [...at, "*"], why: "read" };
  }
  for (const step of stepsOf(ast, at)) {
    const lost = lostBetween(step, new Map());
    if (lost !== undefined) {
      return { at: lost, why: isEnsured(ast) ? "ensured" : "read" };
    }
  }
  return undefined;
};

/** The first field that a schema takes and then leaves out; undefined when it leaves out none. */
export const losesIn = (
  ast: SchemaAST.AST,
  at: Path = [],
  seen = new Set<SchemaAST.AST>()
): Loss | undefined => {
  if (seen.has(ast)) {
    return undefined;
  }
  seen.add(ast);
  const own = lossAt(ast, at);
  if (own !== undefined) {
    return own;
  }
  for (const part of partsAt(ast, at)) {
    const lost = losesIn(part.ast, part.at, seen);
    if (lost !== undefined) {
      return lost;
    }
  }
  return undefined;
};
