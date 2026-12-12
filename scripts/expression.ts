// Reading one expression or statement of code-only source (comments gone, strings emptied, as
// handler-source.ts's `codeOnly` leaves it) by its brackets: where a bracket closes, what a call
// is followed by, the arms of a ternary. handler-source.ts holds the rules that use it.

const OPENS = "([{";
const CLOSES = ")]}";

/** The index of the bracket that closes the one at `open`, or -1 when it never closes. */
export const closing = (text: string, open: number): number => {
  let depth = 0;
  for (let at = open; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (OPENS.includes(char)) {
      depth += 1;
    } else if (CLOSES.includes(char)) {
      depth -= 1;
      if (depth === 0) {
        return at;
      }
    }
  }
  return -1;
};

/** `text` split at `separator` where no bracket is open, each part trimmed. */
export const splitTopLevel = (text: string, separator: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    if (OPENS.includes(char)) {
      depth += 1;
    } else if (CLOSES.includes(char)) {
      depth -= 1;
    } else if (char === separator && depth === 0) {
      parts.push(text.slice(from, at).trim());
      from = at + 1;
    }
  }
  return [...parts, text.slice(from).trim()];
};

/** `expression` without the brackets that wrap all of it, `((x))` as `x`. */
export const unwrapped = (expression: string): string => {
  let inner = expression.trim();
  while (inner.startsWith("(") && closing(inner, 0) === inner.length - 1) {
    inner = inner.slice(1, -1).trim();
  }
  return inner;
};

/** Whether the `?` at `at` is a ternary's, not `?.` or `??`. */
const ternaryMark = (text: string, at: number) =>
  text.charAt(at) === "?" &&
  text.charAt(at + 1) !== "." &&
  text.charAt(at + 1) !== "?" &&
  text.charAt(at - 1) !== "?";

/**
 * The two arms of `expression` when it is a ternary at its top level (`c ? a : b`, an arm a
 * ternary itself included), else undefined.
 */
export const armsOf = (
  expression: string
): readonly [string, string] | undefined => {
  let depth = 0;
  let question = -1;
  let pending = 0;
  for (let at = 0; at < expression.length; at += 1) {
    const char = expression.charAt(at);
    if (OPENS.includes(char)) {
      depth += 1;
    } else if (CLOSES.includes(char)) {
      depth -= 1;
    } else if (depth === 0 && ternaryMark(expression, at)) {
      if (question === -1) {
        question = at;
      }
      pending += 1;
    } else if (depth === 0 && char === ":" && question !== -1) {
      pending -= 1;
      if (pending === 0) {
        return [
          expression.slice(question + 1, at).trim(),
          expression.slice(at + 1).trim(),
        ];
      }
    }
  }
  return undefined;
};

/**
 * What follows the call that opens at `open` in `statement` (the index of its `(`), as the
 * `.pipe(…)` calls after it: the arguments of each, or undefined when anything else follows (a
 * property, another method, an operator, a comma) or the call never closes.
 */
export const pipesAfter = (
  statement: string,
  open: number
): string[][] | undefined => {
  const end = closing(statement, open);
  if (end === -1) {
    return undefined;
  }
  const pipes: string[][] = [];
  let rest = statement.slice(end + 1).trim();
  while (rest !== "") {
    const pipe = /^\.pipe\s*\(/u.exec(rest);
    if (pipe === null) {
      return undefined;
    }
    const opened = pipe[0].length - 1;
    const closed = closing(rest, opened);
    if (closed === -1) {
      return undefined;
    }
    pipes.push(
      splitTopLevel(rest.slice(opened + 1, closed), ",").filter(
        (arg) => arg !== ""
      )
    );
    rest = rest.slice(closed + 1).trim();
  }
  return pipes;
};

/** Whether `expression` is one whole call of `callee` (`callee(…)`, nothing after its `)`). */
export const wholeCall = (expression: string, callee: RegExp): boolean => {
  const head = new RegExp(`^(?:${callee.source})\\s*\\(`, "u").exec(expression);
  return (
    head !== null &&
    closing(expression, head[0].length - 1) === expression.length - 1
  );
};
