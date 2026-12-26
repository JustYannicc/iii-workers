// Why a call is refused whatever the person says. The describe function answers it beside the line, so that
// a gate can tell the agent that made the call without asking anybody. It is what
// refuses the call that says it here, so what is said and what happens are the same: a function that
// always refuses, the input `asked` made, or what a worker checks an input of its own with. Anything else could be told otherwise by then, and says
// nothing.
import * as SchemaAST from "effect/SchemaAST";

import { whyNotOf } from "./line-made.ts";
import type { AnyCall } from "./line-made.ts";
import { whyOf } from "./why-refused.ts";

/** How long what is told may be, as long as a line. */
const MOST = 256;
/** On one line, and no longer than that; undefined where it says nothing. */
const told = (why: string | undefined) => {
  const words = why?.replaceAll(/[\s\p{Cc}]+/gu, " ").trim() ?? "";
  if (words === "") {
    return;
  }
  return words.length <= MOST ? words : `${words.slice(0, MOST - 1)}…`;
};

/** What a describe function takes as the call it describes. */
const argumentsOf = (ast: SchemaAST.AST) =>
  SchemaAST.isObjects(ast)
    ? ast.propertySignatures.find(({ name }) => name === "arguments")?.type
    : undefined;

/** Why the call a describe function was asked about is refused whatever the person says; undefined when nothing tells. */
export const refusalSaid = (
  describes: {
    readonly id: string;
    readonly input: { readonly ast: SchemaAST.AST };
  },
  input: AnyCall
) => {
  const taken = argumentsOf(describes.input.ast);
  return (
    told(whyOf(describes, input)) ??
    (taken === undefined ? undefined : told(whyNotOf(taken)?.(input)))
  );
};
