// What the person asked about a call reads, and why a call is refused before anyone is asked: it
// has a field the function does not take, lacks a name, or its line would not show all of it. The
// person may be asked about such a call before it is refused, so its line says that it will be.
import type { Operation } from "./api.ts";
import type { Given } from "./given.ts";
import { takenBy } from "./marks.ts";
import type { Asking, Mark } from "./marks.ts";
import { namesProblem } from "./names.ts";
import { strangersIn } from "./narrow.ts";
import { dotSegment } from "./request.ts";
import { fitted, isShown, quoted, SHOWN } from "./words.ts";

const TOO_LONG = `the person could not read all of it in the ${SHOWN} characters they are shown; do less at once`;

/** How much of a field's name a refusal repeats: it is the caller's word. */
const MOST_OF_A_NAME = 60;

type Acting<S, F, R> = Exclude<Mark<S, F, R>, { readonly refuses: string }>;

/** The line for a call that asks, or why it has none. */
const lineOf = <S, F, R>(asks: Asking<S, F, R>, given: Given) => {
  const unshown = asks.line(given, SHOWN);
  if ("cannotShow" in unshown) {
    return {
      problem: `${unshown.cannotShow} holds something no line can show the person`,
    };
  }
  const says = fitted((most) => {
    const line = asks.line(given, most);
    return "says" in line ? line.says : "";
  }, given);
  return isShown(says) ? { says } : { problem: TOO_LONG };
};

/** What a call names that its function does not take. */
const strangerProblem = <S, F, R>(mark: Acting<S, F, R>, given: Given) => {
  // The names have their own check, which knows how many there have to be.
  const own = "asks" in mark ? ["names"] : [];
  return strangersIn(given, [...takenBy(mark), ...own])
    .slice(0, 1)
    .map((stranger) => {
      const why = mark.without?.[stranger];
      return `${quoted(stranger, MOST_OF_A_NAME)} is not taken here${why === undefined ? "" : `: ${why}`}`;
    })
    .at(0);
};

/** Why a call that acts is refused before anyone is asked; undefined when it is not. */
export const problemOf = <S, F, R>(
  mark: Acting<S, F, R>,
  operation: Operation,
  given: Given
): string | undefined => {
  const early =
    strangerProblem(mark, given) ??
    mark.refusedFor?.(given) ??
    dotSegment(operation, given)?.reason;
  return early !== undefined || !("asks" in mark)
    ? early
    : (namesProblem(mark.asks.names, given) ??
        lineOf(mark.asks, given).problem);
};

/** The line of a call that will not be sent, with why. */
export const refusedBecause = (why: string) => `This will be refused: ${why}`;

/** The line the person is shown: what the call does, or that it will be refused and why. */
export const shownFor = <S, F, R>(
  mark: Extract<Mark<S, F, R>, { readonly asks: unknown }>,
  operation: Operation,
  given: Given
) => {
  const problem = problemOf(mark, operation, given);
  return problem === undefined
    ? (lineOf(mark.asks, given).says ?? "")
    : refusedBecause(problem);
};
