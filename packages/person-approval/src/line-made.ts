// Whether the line of a function can leave names out, known from its contract alone: `askedWithTotals`
// marks the input it makes. No line is made to tell, since one that is made when the call runs need not
// be the one the person read.
import { memoize } from "effect/Function";
import type * as SchemaAST from "effect/SchemaAST";

import { partsAt } from "./line-loses.ts";

/** What the check of an input is annotated with whose line can leave names out. */
export const CAN_LEAVE_OUT = "person-approval/canLeaveOut";

/** How many parts are looked at: a schema that contains itself, built anew each time, has no end. */
const MOST_PARTS = 10_000;

/** A schema and all it is made of: its own parts and what it is read from; `isAll` unless it has more. */
export const partsIn = (ast: SchemaAST.AST) => {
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
