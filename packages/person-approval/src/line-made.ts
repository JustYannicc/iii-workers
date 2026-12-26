// What a contract tells of the line its person reads, before any call. Whether that can leave names out: `askedWithTotals`
// marks the input it makes. No line is made to tell, since one that is made when the call runs need not
// be the one the person read. And which `asked` a schema and a line come from, so that the two can be
// held to each other.
import { memoize } from "effect/Function";
import * as Predicate from "effect/Predicate";
import type * as SchemaAST from "effect/SchemaAST";

import { partsAt } from "./line-loses.ts";

/** What the check of an input is annotated with whose line can leave names out. */
export const CAN_LEAVE_OUT = "person-approval/canLeaveOut";

/**
 * What a check of an input is annotated with whose line is not one of `asked`, and can leave names
 * out: each call of its function then runs only on an allow by someone who was shown all of it, as
 * with `askedWithTotals`. Such a line says how many there are and that there is more to read.
 */
export const leavesNamesOut = { [CAN_LEAVE_OUT]: true } as const;

/** How many parts are looked at: a schema that contains itself, built anew each time, has no end. */
const MOST_PARTS = 10_000;

/** A schema and all it is made of: its own parts and what it is read from; `isAll` unless it has more. */
const partsIn = (ast: SchemaAST.AST) => {
  const parts = new Set([ast]);
  // What is added on the way is gone through too.
  for (const one of parts) {
    for (const part of partsAt(one, [])) {
      if (parts.size >= MOST_PARTS) {
        return { isAll: false, parts };
      }
      parts.add(part.ast);
    }
  }
  return { isAll: true, parts };
};

const isMarked = ({ checks }: SchemaAST.AST) =>
  (checks ?? []).some(
    ({ annotations }) => annotations?.[CAN_LEAVE_OUT] === true
  );

/**
 * Whether the person could read less than all of a call in the line of its function: an input whose line
 * can leave names out is in the function's, or that has no end, so that nothing tells.
 */
export const canLeaveOut = memoize((input: SchemaAST.AST): boolean => {
  const { isAll, parts } = partsIn(input);
  return !isAll || [...parts].some(isMarked);
});

/** A call as its schema decoded it, whichever function it is for. */
export type AnyCall = Extract<WeakKey, object>;

/** What a schema that `asked` made says of itself. */
export interface Made {
  readonly as: "described" | "input";
  /** The same object for all that one `asked` made. */
  readonly by: object;
  /** Why the input refuses a call that was read, whatever the person says; undefined when it does not. */
  readonly whyNot?: (input: AnyCall) => string | undefined;
}

/** Where such a schema holds the key to that. */
const MADE = "person-approval/made";
const made = new WeakMap<object, Made>();

/** What the check of such a schema is annotated with. */
export const madeAs = (what: Made) => {
  const key = {};
  made.set(key, what);
  return { [MADE]: key };
};

/** The last one counts: an `asked` of another's input is held to its own line, not to the other's. */
const madeOf = ({ checks }: SchemaAST.AST) =>
  (checks ?? [])
    .map(({ annotations }) => annotations?.[MADE])
    .filter(Predicate.isObject)
    .map((key) => made.get(key))
    .findLast((what) => what !== undefined);

/** What `asked` made of a call to describe tells why it is refused; undefined for any other schema. */
export const whyNotOf = (ast: SchemaAST.AST) => madeOf(ast)?.whyNot;

/** Every schema that `asked` made in this one, itself among them. */
export const madeIn = (ast: SchemaAST.AST): readonly Made[] =>
  [...partsIn(ast).parts].flatMap((part) => madeOf(part) ?? []);

type Line = (input: never) => string;
const lines = new WeakMap<Line, Made["by"]>();

/** Remembers which `asked` made a line. */
export const lineBy = <L extends Line>(by: Made["by"], line: L): L => {
  lines.set(line, by);
  return line;
};

/** Whether a line is one that `asked` made, and none of the schemas in this one is of the same. */
export const isStrange = (line: Line, ast: SchemaAST.AST) => {
  const by = lines.get(line);
  return by !== undefined && madeIn(ast).every((one) => one.by !== by);
};
