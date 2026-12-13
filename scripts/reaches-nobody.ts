// What a spend's handler may do before it asks for the person's approval, and a tap on a refusal
// after it, because it reaches nobody: take and write the wide-event logger, log through Effect,
// bind consts from the input, decode it, and check it with a function of the worker's that only
// answers. handler-source.ts holds the order around the approval.
import { actsThrough, definitionOf } from "./code-text.ts";
import { onlyAnswers } from "./only-answers.ts";
import { CHECK_ACTING } from "./reaches-out.ts";

/**
 * What a handler may do before it asks for the person's approval, because it reaches nobody: take
 * the wide-event logger (`const log = yield* EvlogLogger`) and write to it (`log.set`, `log.info`,
 * `log.warn`, `log.error`), log through Effect (`Effect.log…`, `Effect.annotateCurrentSpan`), bind
 * consts from the input or from those, and decode or encode the input with a `Schema`. Nothing in
 * them may call anything else. Everything else, another `yield*` included, acts.
 */
const NO_CALL = /^[^()]*$/u;

/** The names a parameter list or a `const` pattern binds. */
export const namesIn = (pattern: string): string[] =>
  [...pattern.matchAll(/[A-Za-z_$][\w$]*/gu)].map(([name]) => name);

/** Whether `expression` is a path from a name in `known`, such as `input.quote`. */
const pathFrom = (expression: string, known: ReadonlySet<string>) => {
  const root = /^\.{0,3}(?<root>[A-Za-z_$][\w$]*)(?:\.[\w$]+)*$/u.exec(
    expression.trim()
  );
  return root?.groups?.root !== undefined && known.has(root.groups.root);
};

/** `const <name> = yield* EvlogLogger`: the logger, taken. */
const takesLogger = (statement: string, loggers: Set<string>) => {
  const name = /^const\s+(?<name>[\w$]+)\s*=\s*yield\*\s*EvlogLogger$/u.exec(
    statement
  )?.groups?.name;
  if (name !== undefined) {
    loggers.add(name);
  }
  return name !== undefined;
};

/** `log.set(…)`, `log.info(…)`, `log.warn(…)`, `log.error(…)` on a logger taken, calling nothing. */
const writesLog = (statement: string, loggers: ReadonlySet<string>) => {
  const written =
    /^(?<name>[\w$]+)\.(?:set|info|warn|error)\((?<args>[\s\S]*)\)$/u.exec(
      statement
    )?.groups;
  return (
    written?.name !== undefined &&
    loggers.has(written.name) &&
    NO_CALL.test(written.args ?? "")
  );
};

/** `yield* Effect.log…(…)` or `yield* Effect.annotateCurrentSpan(…)`, calling nothing. */
const logsThroughEffect = (statement: string) => {
  const args =
    /^yield\*\s*Effect\.(?:log\w*|annotateCurrentSpan)\((?<args>[\s\S]*)\)$/u.exec(
      statement
    )?.groups?.args;
  return args !== undefined && NO_CALL.test(args);
};

/** `const <pattern> = <the input, or a Schema decode or encode of it>`, binding its names. */
const bindsFromInput = (statement: string, known: Set<string>) => {
  const bound = /^const\s+(?<pattern>[^=]+?)\s*=\s*(?<value>[\s\S]+)$/u.exec(
    statement
  )?.groups;
  if (bound?.pattern === undefined || bound.value === undefined) {
    return false;
  }
  const decoded =
    /^(?:yield\*\s*)?Schema\.(?:decode|encode)\w*\((?<schema>[\w$.]+)\)\((?<of>[^()]*)\)$/u.exec(
      bound.value.trim()
    )?.groups?.of;
  const pure =
    pathFrom(bound.value, known) ||
    (decoded !== undefined && pathFrom(decoded, known));
  if (pure) {
    for (const name of namesIn(bound.pattern)) {
      known.add(name);
    }
  }
  return pure;
};

/**
 * What a check of the input may not hold itself, its own helpers aside: a method call other than
 * `Effect.fail(…)`, an optional call (`f?.(…)`) or a tagged template.
 */
const CHECK_CALLS = /\.\s*[\w$]+\s*\(|\?\.\(|[\w$)\]]`/u;

/**
 * `yield* <check>(<input>)`: a check the worker defines (`const <check> = (…) => …`) that only
 * answers from what it is given, such as a refusal of arguments holding a credential: every
 * `return` and every branch of it is exactly `Effect.void` or `Effect.fail(new <Failure>(…))`,
 * nothing in it yields, runs, combines or reaches anything, and the only calls in it, in a branch's
 * condition, a const, a template or a failure's arguments alike, are of the worker's own helpers
 * that, followed through the helpers they call, act in none of those ways either.
 */
const checksInput = (
  statement: string,
  known: ReadonlySet<string>,
  source: string
) => {
  const called = /^yield\*\s*(?<check>[\w$]+)\((?<args>[^()]*)\)$/u.exec(
    statement
  )?.groups;
  if (called?.check === undefined) {
    return false;
  }
  const args = (called.args ?? "").split(",").map((arg) => arg.trim());
  if (!args.every((arg) => arg === "" || pathFrom(arg, known))) {
    return false;
  }
  const defined = definitionOf(source, called.check);
  return (
    defined !== undefined &&
    onlyAnswers(defined) &&
    !CHECK_CALLS.test(defined.replaceAll(/\bEffect\.fail\(/gu, "(")) &&
    actsThrough(defined, source, CHECK_ACTING) === undefined
  );
};

/**
 * Whether `statement` reaches nobody, given the names already bound from the input, the loggers
 * taken and the worker's source: what may come before the approval.
 */
export const reachesNobody = (
  statement: string,
  known: Set<string>,
  loggers: Set<string>,
  source: string
): boolean =>
  takesLogger(statement, loggers) ||
  writesLog(statement, loggers) ||
  logsThroughEffect(statement) ||
  bindsFromInput(statement, known) ||
  checksInput(statement, known, source);

/**
 * What a tap on the refusal may do with it, as before the approval: log through Effect
 * (`Effect.log…`, `Effect.annotateCurrentSpan`), write to a logger the handler took
 * (`Effect.sync(() => log.set(…))`), or nothing (`Effect.void`), calling nothing else; a tag
 * (`tapErrorTag`'s) is a string. Directly, or as the body of an arrow.
 */
export const onlyNotes = (
  arg: string,
  loggers: ReadonlySet<string>
): boolean => {
  const body = arg.replace(/^(?:\([^()]*\)|[\w$]+)\s*=>\s*/u, "").trim();
  if (body === "Effect.void" || body === '""' || body === "''") {
    return true;
  }
  const logged =
    /^Effect\.(?:log\w*|annotateCurrentSpan)\((?<args>[\s\S]*)\)$/u.exec(body)
      ?.groups?.args;
  if (logged !== undefined) {
    return NO_CALL.test(logged);
  }
  const written = /^Effect\.sync\(\s*\(\)\s*=>\s*(?<write>[\s\S]*)\)$/u.exec(
    body
  )?.groups?.write;
  return written !== undefined && writesLog(written.trim(), loggers);
};
