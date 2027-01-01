import { CallFailed } from "iii-effect/contract";

const CHECK = "iii couldn't take that. Check what you entered.";
const LENGTH =
  /^Expected a value with a length of (?<bound>at least|at most) (?<count>\d{1,9})$/u;
const BETWEEN =
  /^Expected a value between (?<from>-?\d{1,16}(?:\.\d{1,12})?) and (?<to>-?\d{1,16}(?:\.\d{1,12})?)$/u;
const LIMIT =
  /^Expected a value (?<direction>greater|less) than(?<inclusive> or equal to)? (?<value>-?\d{1,16}(?:\.\d{1,12})?)$/u;
const FIRST_END = /, got |\n/u;
const CHOICE = /^Expected "[^"]*" \| "/u;

// The same words stand for a text and for a list, so they name neither characters nor entries.
const lengthWords = (bound: string, count: string) => {
  if (bound === "at least" && count === "1") {
    return "Enter a value.";
  }
  return bound === "at least"
    ? `That's too short: ${count} or more.`
    : `That's too long: ${count} or less.`;
};

const limitWords = (direction: string, inclusive: boolean, value: string) => {
  if (inclusive) {
    return `Enter ${value} or ${direction === "greater" ? "more" : "less"}.`;
  }
  return `Enter a number ${direction} than ${value}.`;
};

/** Of an expectation with a length or a number in it. */
const measured = (issue: string) => {
  const { bound, count } = LENGTH.exec(issue)?.groups ?? {};
  if (bound !== undefined && count !== undefined) {
    return lengthWords(bound, count);
  }
  const { from, to } = BETWEEN.exec(issue)?.groups ?? {};
  if (from !== undefined && to !== undefined) {
    return `Enter a number between ${from} and ${to}.`;
  }
  const { direction, inclusive, value } = LIMIT.exec(issue)?.groups ?? {};
  return direction === undefined || value === undefined
    ? undefined
    : limitWords(direction, inclusive !== undefined, value);
};

const words = (issue: string): string => {
  const sized = measured(issue);
  if (sized !== undefined) {
    return sized;
  }
  if (CHOICE.test(issue)) {
    return "Choose one of the available options.";
  }
  if (issue.startsWith("Expected a string matching the RegExp ")) {
    return "Check the format and try again.";
  }
  switch (issue) {
    case "Expected a string with no leading or trailing whitespace": {
      return "Remove spaces at the start and end.";
    }
    case "Missing key": {
      return "Enter a value.";
    }
    case "Expected number":
    case "Expected a finite number":
    case "Expected a string representing a finite number": {
      return "Enter a number.";
    }
    case "Expected an integer": {
      return "Enter a whole number.";
    }
    default: {
      return CHECK;
    }
  }
};

// Only read the first expectation from iii-effect's invalidInput. Never copy a path, a
// reported value, a pattern or the choices themselves into what a person sees.
const prefixOf = (failure: CallFailed) =>
  `invalid input for ${failure.functionId}: `;

const inputWords = (failure: CallFailed) => {
  const prefix = prefixOf(failure);
  if (!failure.message.startsWith(prefix)) {
    return CHECK;
  }
  const [issue = ""] = failure.message.slice(prefix.length).split(FIRST_END, 1);
  return words(issue);
};

/** Only a page makes one, after the call has decoded the worker's failure. */
export class PageInputError extends CallFailed {
  constructor(failure: CallFailed) {
    super({
      code: failure.code,
      functionId: failure.functionId,
      message: inputWords(failure),
      origin: failure.origin,
    });
  }
}

// A refusal passed through another worker keeps its invocation_failed code and names
// both functions in its summary. Show the fallback for that one too.
export const presentFailure = (failure: CallFailed): CallFailed => {
  const { code, message, origin } = failure;
  const forwarded =
    code === "invocation_failed" &&
    origin !== undefined &&
    message.startsWith(`${origin} invalid_input: `);
  return code === "invalid_input" ||
    forwarded ||
    message.startsWith(prefixOf(failure))
    ? new PageInputError(failure)
    : failure;
};
