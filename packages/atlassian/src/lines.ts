// What the person asked about a call reads, and why a call is refused whatever they say: it
// has a field the function does not take, lacks a name, or its line would not show all of it. The
// gate asks about such a call all the same, so its line says that it will be refused; a yes then
// changes nothing.
import { leavesNamesOut } from "person-approval/line";

import type { Given } from "./given.ts";
import { takenBy } from "./marks.ts";
import type { Asks, Mark } from "./marks.ts";
import { namesProblem } from "./names.ts";
import { strangersIn } from "./narrow.ts";
import { fitted, isShown, quoted, SHOWN } from "./words.ts";

const TOO_LONG = `the person could not read all of it in the ${SHOWN} characters they are shown`;

/** How much of a field's name a refusal repeats: it is the caller's word. */
const MOST_OF_A_NAME = 60;

type Acting<S, F, R> = Exclude<Mark<S, F, R>, { readonly refuses: string }>;

/** The line for a call that asks, or why it has none. */
const lineOf = <S, F, R>(
  { asks }: Pick<Asks<S, F, R>, "asks">,
  given: Given
) => {
  let refused: string | undefined;
  let isLong = false;
  // Numbers in place of names only where the line with the names does not do, and only for a
  // function whose every call was shown whole.
  for (const counted of asks.counts ? [false, true] : [false]) {
    const line = asks.line(given, SHOWN, counted);
    if ("refused" in line) {
      refused ??= line.refused;
    } else {
      const says = fitted((most) => {
        const shorter = asks.line(given, most, counted);
        // What cannot be said shorter stays as long as it is.
        return "says" in shorter ? shorter.says : line.says;
      }, given);
      if (isShown(says)) {
        return { says };
      }
      isLong = true;
    }
  }
  return {
    problem:
      isLong || refused === undefined
        ? `${TOO_LONG}; ${asks.tooMuch(given)}`
        : refused,
  };
};

/** What a call names that its function does not take. */
const strangerProblem = <S, F, R>(mark: Acting<S, F, R>, given: Given) => {
  // The names have their own check, which knows how many there have to be.
  const own = "asks" in mark ? ["names"] : [];
  return strangersIn(given, [...takenBy(mark), ...own])
    .slice(0, 1)
    .map((stranger) => {
      const why = mark.without?.[stranger] ?? mark.others;
      return `${quoted(stranger, MOST_OF_A_NAME)} is not taken here${why === undefined ? "" : `: ${why}`}`;
    })
    .at(0);
};

/**
 * Why a call that acts is refused, and nothing changes; undefined when it is not. `unsendable` is
 * why it could not be sent, when the caller knows.
 */
export const problemOf = <S, F, R>(
  mark: Acting<S, F, R>,
  given: Given,
  unsendable?: string
): string | undefined => {
  const early =
    strangerProblem(mark, given) ?? mark.refusedFor?.(given) ?? unsendable;
  if (early !== undefined || !("asks" in mark)) {
    return early;
  }
  const unnamed = namesProblem(mark.asks.names, given);
  return unnamed === undefined
    ? lineOf(mark, given).problem
    : (mark.asks.unshowable(given) ?? unnamed);
};

/** Said of a call the function's input cannot read at all. */
export const NOT_TAKEN = "it does not fit what the function takes";

/** The line of a call that will not be sent, with why. */
export const refusedBecause = (why: string) => `This will be refused: ${why}`;

/** The line the person is shown: what the call does, or that it will be refused and why. */
export const shownFor = <S, F, R>(
  mark: Asks<S, F, R>,
  given: Given,
  unsendable?: string
) => {
  const problem = problemOf(mark, given, unsendable);
  return problem === undefined
    ? (lineOf(mark, given).says ?? "")
    : refusedBecause(problem);
};

/** What the check of an input tells `requirePersonApproval` whose line can count instead of naming. */
export const shownWhole = <S, F, R>(mark: Asks<S, F, R>) =>
  mark.asks.counts ? leavesNamesOut : undefined;
