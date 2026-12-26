// What is known of a call to describe that has a field its function does not take: such a call is refused
// whatever the person says. The input of `takesOnly` refuses to read it, so its describe function reads it
// with another, which takes the call and remembers here which fields are too many. Apart from what does the
// reading, since contracts are part of a worker's page too.
import type * as Schema from "effect/Schema";
import type { WireSchema } from "iii-effect/contract";

import type { AnyCall } from "./line-made.ts";

export interface Stray {
  /** Whether the line of the function says it by itself, as the one of `asked` does. */
  readonly isInLine: boolean;
  /** For the person, with the name as it was sent. */
  readonly read: string;
  /** For who made the call, as the function's own failure has it. */
  readonly told: string;
}

const strays = new WeakMap<object, Stray>();

/** Remembers of a call, as it was read, that it has fields its function does not take. */
export const hasStray = (input: AnyCall, stray: Stray) => {
  strays.set(input, stray);
};

/** The fields too many of a call that was read to describe it; undefined when it has none. */
export const strayIn = (input: AnyCall) => strays.get(input);

type Opens = <I>(input: WireSchema<I>) => WireSchema<I>;
const openings = new WeakMap<object, Opens>();

/** What reads the call as it is sent: the same under checks added later, which make another schema. */
const sentBy = ({ ast }: Pick<Schema.Top, "ast">) => ast.encoding?.at(-1)?.to;

/** Remembers how such an input is read where the call is only described. */
export const opensBy = (input: Pick<Schema.Top, "ast">, opens: Opens) => {
  const sent = sentBy(input);
  if (sent !== undefined) {
    openings.set(sent, opens);
  }
};

/**
 * The input to describe calls with: one of `takesOnly`, also with checks of the worker's own, takes a call
 * with a field too many here, and any other input is as it was.
 */
export const opened = <I>(input: WireSchema<I>): WireSchema<I> => {
  const sent = sentBy(input);
  const opens = sent === undefined ? undefined : openings.get(sent);
  return opens === undefined ? input : opens(input);
};
