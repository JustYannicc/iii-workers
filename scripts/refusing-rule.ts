// A write that says it refuses (`refuses`) only refuses: every handler of it is person-approval's
// `refusing(<contract>, …)`, its refusal and note reach nothing, followed through the worker's own
// helpers for the note, and nothing asks for the person's approval of it. on-behalf.ts applies it.
import {
  actsThrough,
  codeOnly,
  definitionOf,
  escape,
  QUALIFIED,
} from "./code-text.ts";
import { closing, splitTopLevel } from "./expression.ts";
import { handlersOf } from "./handler-source.ts";
import { CHECK_ACTING, reachesOut } from "./reaches-out.ts";

/** A function as this rule reads it. */
export interface Refuser {
  readonly id: string;
  /** The name `src/contracts.ts` exports it under. */
  readonly name: string;
  /** Why it cannot act yet (`refuses`). */
  readonly refuses: string | undefined;
}

/**
 * What the note of a `refusing(<contract>, <refusal>, <note>)` handler may do, followed through the
 * worker's own helpers: what a check of the input may (`CHECK_ACTING`). It is an inline arrow, or a
 * const the worker defines; anything else is out of sight.
 */
const noteActs = (handler: string, code: string): string[] => {
  const open = /\brefusing\(/u.exec(handler);
  if (open === null) {
    return [];
  }
  const at = open.index + open[0].length - 1;
  const note = splitTopLevel(
    handler.slice(at + 1, closing(handler, at)),
    ","
  ).at(2);
  if (note === undefined || note === "") {
    return [];
  }
  const named = /^[\w$]+$/u.test(note) ? definitionOf(code, note) : note;
  if (named === undefined) {
    return [
      `its note, ${note}, which the worker does not define; pass an inline arrow or a const of the worker's`,
    ];
  }
  const why = actsThrough(named, code, CHECK_ACTING);
  return why === undefined ? [] : [`its note (${why})`];
};

/**
 * A function that says it refuses only refuses: every handler of it is person-approval's
 * `refusing(<contract>, …)`, what it is given reaches nothing, and nothing asks for the person's
 * approval of it anywhere, which would never run.
 */
export const refusingProblems = (
  fn: Refuser,
  source: string,
  approves: boolean
): string[] => {
  if (fn.refuses === undefined) {
    return [];
  }
  const name = escape(fn.name);
  const served = [
    ...source.matchAll(
      new RegExp(`\\bimplement\\(\\s*${QUALIFIED}${name}\\b`, "gu")
    ),
  ].length;
  const byRefusing = [
    ...source.matchAll(
      new RegExp(
        `\\bimplement\\(\\s*${QUALIFIED}${name}\\s*,\\s*refusing\\(\\s*${QUALIFIED}${name}\\b`,
        "gu"
      )
    ),
  ].length;
  const handlers = handlersOf(source, fn.name);
  const found = [
    ...new Set([
      ...handlers.flatMap(reachesOut),
      ...handlers.flatMap((handler) => noteActs(handler, codeOnly(source))),
    ]),
  ];
  const elsewhere =
    approves &&
    !found.includes("requirePersonApproval(") &&
    !found.includes("spend(")
      ? [`requirePersonApproval(${fn.name}) or spend(${fn.name}, …) elsewhere`]
      : [];
  const all = [...found, ...elsewhere];
  return [
    ...(served > 0 && byRefusing === served
      ? []
      : [
          `${fn.id} says it refuses (${JSON.stringify(fn.refuses)}), but ${served === 0 ? "no handler serves it" : `a handler of it is not refusing(${fn.name}, …)`}. Fix: \`implement(${fn.name}, refusing(${fn.name}, (input) => new <Refusal>({ … })))\` with refusing from person-approval; or drop refuses and ask for the person's approval with \`yield* requirePersonApproval(${fn.name})\``,
        ]),
    ...(all.length === 0
      ? []
      : [
          `${fn.id} says it refuses (${JSON.stringify(fn.refuses)}), but its handler (implement(${fn.name}, …)) reaches out: ${all.join(", ")}. Fix: refuse before anything else, with nothing but the refusal in the handler; or drop refuses and ask for the person's approval with \`yield* requirePersonApproval(${fn.name})\``,
        ]),
  ];
};
