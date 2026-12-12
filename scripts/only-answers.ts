// Whether a check of a handler's input only answers, read as code-only text: the definition
// `const <check> = (…) => …`, whose arrow body, every `return` and every branch (ternary arms,
// `if` returns) is exactly `Effect.void` or `Effect.fail(new <Failure>(…))`. handler-source.ts
// admits such a check before the person's approval.
import { armsOf, closing, unwrapped, wholeCall } from "./expression.ts";

/** `Effect.void`, `Effect.fail(new <Failure>(…))`, or a ternary whose every arm is one of them. */
const answers = (expression: string): boolean => {
  const answer = unwrapped(expression);
  if (answer === "Effect.void") {
    return true;
  }
  if (wholeCall(answer, /Effect\.fail/u)) {
    const failure = answer.slice(answer.indexOf("(") + 1, -1).trim();
    return wholeCall(failure, /new\s+[\w$.]+/u);
  }
  const arms = armsOf(answer);
  return arms !== undefined && arms.every(answers);
};

/** The index of the first `;` no bracket holds, or -1. */
const splitAt = (text: string): number => {
  let depth = 0;
  for (let at = 0; at < text.length; at += 1) {
    const char = text.charAt(at);
    if ("([{".includes(char)) {
      depth += 1;
    } else if (")]}".includes(char)) {
      depth -= 1;
    } else if (char === ";" && depth === 0) {
      return at;
    }
  }
  return -1;
};

/** Whether a block only answers: consts, `if (…)` around what only answers, and at least one `return` of an answer. */
const blockAnswers = (block: string): boolean => {
  const statements = blockStatements(block);
  return (
    statements.some((statement) => statement.startsWith("return")) &&
    statements.every(statementAnswers)
  );
};

const statementAnswers = (statement: string): boolean => {
  const returned = /^return\b(?<value>[\s\S]*)$/u.exec(statement)?.groups
    ?.value;
  if (returned !== undefined) {
    return answers(returned);
  }
  if (/^(?:const|let)\s/u.test(statement)) {
    return true;
  }
  const condition = /^if\s*\(/u.exec(statement);
  if (condition === null) {
    return false;
  }
  const body = statement
    .slice(closing(statement, condition[0].length - 1) + 1)
    .trim();
  return body.startsWith("{") && closing(body, 0) === body.length - 1
    ? blockAnswers(body.slice(1, -1))
    : statementAnswers(body.replace(/;$/u, "").trim());
};

/** The statements of a block, an `if` with its braced body counted as one. */
const blockStatements = (block: string): string[] => {
  const found: string[] = [];
  let rest = block.trim();
  while (rest !== "") {
    const condition = /^if\s*\(/u.exec(rest);
    let end = -1;
    if (condition === null) {
      const semicolon = splitAt(rest);
      end = semicolon === -1 ? rest.length : semicolon;
    } else {
      const closed = closing(rest, condition[0].length - 1);
      const after = rest.slice(closed + 1).trimStart();
      const start = rest.length - after.length;
      end = after.startsWith("{")
        ? start + closing(after, 0) + 1
        : start + Math.max(splitAt(after), 0);
      if (closed === -1 || end < start) {
        return [rest];
      }
    }
    found.push(rest.slice(0, end).trim());
    rest = rest.slice(end).replace(/^\s*;/u, "").trim();
  }
  return found;
};

/**
 * Whether the definition `const <check> = (…) => …` only answers: its arrow's body, and every
 * `return` and every branch in it, is exactly `Effect.void` or `Effect.fail(new <Failure>(…))`.
 */
export const onlyAnswers = (definition: string): boolean => {
  const value = /^(?:export )?const [\w$]+\s*=\s*(?<value>[\s\S]*)$/u
    .exec(definition.trim())
    ?.groups?.value?.trim()
    .replace(/;$/u, "")
    .trim();
  if (value === undefined) {
    return false;
  }
  const params = value.startsWith("(")
    ? closing(value, 0)
    : (/^[\w$]+/u.exec(value)?.[0].length ?? 0) - 1;
  const rest = value.slice(params + 1);
  const arrow = rest.indexOf("=>");
  if (
    params < 0 ||
    arrow === -1 ||
    !/^\s*(?::[^=]*)?$/u.test(rest.slice(0, arrow))
  ) {
    return false;
  }
  const body = rest.slice(arrow + 2).trim();
  return body.startsWith("{") && closing(body, 0) === body.length - 1
    ? blockAnswers(body.slice(1, -1))
    : answers(body);
};
