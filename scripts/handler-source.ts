// What a worker's source says a handler does, read as text: the handlers of one contract, and what
// a spend's handler does before it asks for the person's approval and right after. It reads text,
// not control flow, so what a helper does out of sight is not seen. on-behalf.ts holds the rules
// that use it.
import { codeOnly, escape, QUALIFIED } from "./code-text.ts";
import { closing, pipesAfter, splitTopLevel, wholeCall } from "./expression.ts";
import { namesIn, onlyNotes, reachesNobody } from "./reaches-nobody.ts";

/**
 * The source of every handler `implement(<name>, …)` (or `implement(<module>.<name>, …)`, for a
 * contract read off an import or a factory's result) defines in `source`, as code only: each up to
 * the next `implement(`, or the next line that starts a top-level declaration or comment,
 * whichever is first, so the end of one file is not read as part of the last handler in it.
 * Every one is read, so a stand-in or a decoy before the real handler hides nothing.
 */
export const handlersOf = (source: string, name: string): string[] =>
  [
    ...source.matchAll(
      new RegExp(`\\bimplement\\(\\s*${QUALIFIED}${escape(name)}\\b`, "gu")
    ),
  ].map((start) => {
    const rest = source.slice(start.index + start[0].length);
    const next = rest.search(
      /\bimplement\(|^(?:export |const |let |function |class |import |\/[*/])/mu
    );
    return codeOnly(next === -1 ? rest : rest.slice(0, next));
  });

/** `parts` trimmed, the empty ones left out. */
const trimmed = (parts: readonly string[]) =>
  parts.flatMap((part) => (part.trim() === "" ? [] : [part.trim()]));

/** The statements of a generator's body, split at `;` outside brackets, up to its closing brace. */
const statementsOf = (body: string): string[] => {
  const found: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < body.length; at += 1) {
    const char = body.charAt(at);
    if ("([{".includes(char)) {
      depth += 1;
    } else if (")]}".includes(char)) {
      depth -= 1;
      if (depth < 0) {
        return trimmed([...found, body.slice(from, at)]);
      }
    } else if (char === ";" && depth === 0) {
      found.push(body.slice(from, at));
      from = at + 1;
    }
  }
  return trimmed([...found, body.slice(from)]);
};

/** The names a handler's own parameters bind: what "the input" is. */
const inputNames = (handler: string): string[] => {
  const params = /^\s*,\s*(?:\((?<list>[^)]*)\)|(?<one>[\w$]+))\s*=>/u.exec(
    handler
  );
  return namesIn(params?.groups?.list ?? params?.groups?.one ?? "");
};

const oneLine = (text: string) =>
  text.replaceAll(/\s+/gu, " ").trim().slice(0, 80);

/**
 * What may follow the approval call in its own statement: nothing, or `.pipe(…)` of taps
 * (`Effect.tap…(…)`, such as `tapError`, which notes a refusal). Anything else (a recovery, a
 * flip, a fork, a `when`, a timeout, a race) can let a refused approval go on, so it fails,
 * whether or not it would today.
 */
const TAP = /Effect\.tap\w*/u;

/** In a handler without a generator, the rest of the handler follows too: it runs on success only. */
const SEQUENCES = /Effect\.(?:tap\w*|andThen|flatMap|map)/u;

/** A tap that runs on the refusal: every one but `Effect.tap`, which runs on success only. */
const ON_REFUSAL = /^Effect\.tap\w+\s*\(/u;

/** Whether `arg`, one argument of a `.pipe(…)` after the approval, may follow it. */
const mayFollow = (
  arg: string,
  allowed: RegExp,
  loggers: ReadonlySet<string>
): boolean => {
  if (!wholeCall(arg, allowed)) {
    return false;
  }
  if (!ON_REFUSAL.test(arg)) {
    return true;
  }
  const open = arg.indexOf("(");
  return splitTopLevel(arg.slice(open + 1, closing(arg, open)), ",")
    .filter((each) => each !== "")
    .every((each) => onlyNotes(each, loggers));
};

/**
 * What follows the approval call opening at `open`, when more than `allowed` may, or a tap on the
 * refusal does more than note it: the text of it.
 */
const followsWith = (
  statement: string,
  open: number,
  allowed: RegExp,
  loggers: ReadonlySet<string>
): string | undefined => {
  const pipes = pipesAfter(statement, open);
  if (
    pipes !== undefined &&
    pipes.every((args) => args.every((arg) => mayFollow(arg, allowed, loggers)))
  ) {
    return undefined;
  }
  return oneLine(statement.slice(closing(statement, open) + 1)) || statement;
};

/** What a handler does wrong around its approval, when it does: it acts first, never asks, or swallows the refusal. */
export type Unasked =
  | { readonly kind: "acts"; readonly text: string }
  | { readonly kind: "never" }
  | { readonly kind: "swallows"; readonly text: string };

/**
 * A handler without a generator: it starts with the approval, and only taps and what runs on its
 * success (`andThen`, `flatMap`, `map`) follow it.
 */
const pipeStyle = (handler: string, asks: RegExp): Unasked | undefined => {
  const arrow = handler.indexOf("=>");
  const [body = ""] = statementsOf(
    arrow === -1 ? handler : handler.slice(arrow + 2)
  );
  const call = /[\w$.]+\(/u.exec(body);
  if (call === null) {
    return { kind: "never" };
  }
  if (call.index !== 0 || !asks.test(body)) {
    return { kind: "acts", text: oneLine(body) };
  }
  const follows = followsWith(body, call[0].length - 1, SEQUENCES, new Set());
  return follows === undefined
    ? undefined
    : { kind: "swallows", text: follows };
};

/**
 * What a handler does before it asks for the person's approval, when that is wrong: undefined when
 * the approval comes before anything that reaches anyone. In a generator handler only what
 * `reachesNobody` admits may come before the approval, `Effect.gen(` alone between the handler's
 * arrow and its generator, and the approval's own statement may not recover its failure; a handler
 * without a generator must start with the approval.
 */
export const beforeApproval = (
  handler: string,
  asks: RegExp,
  source: string
): Unasked | undefined => {
  const generator = /function\*[^{]*\{/u.exec(handler);
  if (generator === null) {
    return pipeStyle(handler, asks);
  }
  const arrow = handler.indexOf("=>");
  const opening = handler.slice(arrow === -1 ? 0 : arrow + 2, generator.index);
  if (!/^\s*Effect\.gen\(\s*$/u.test(opening)) {
    return { kind: "acts", text: oneLine(opening) };
  }
  const known = new Set(inputNames(handler));
  const loggers = new Set<string>();
  const asked = new RegExp(
    `^(?:const\\s+[^=]+=\\s*)?yield\\*\\s*${asks.source.replace(/^\^/u, "")}`,
    "u"
  );
  for (const statement of statementsOf(
    handler.slice(generator.index + generator[0].length)
  )) {
    if (asked.test(statement)) {
      const open = statement.indexOf("(", statement.indexOf("yield*"));
      const follows = followsWith(statement, open, TAP, loggers);
      return follows === undefined
        ? undefined
        : { kind: "swallows", text: follows };
    }
    if (!reachesNobody(statement, known, loggers, source)) {
      return { kind: "acts", text: oneLine(statement) };
    }
  }
  return { kind: "never" };
};
