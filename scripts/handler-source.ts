// What a worker's source says a handler does, read as text: its code without comments or strings,
// the handlers of one contract, what in them reaches out, and what a spend's handler does before
// it asks for the person's approval. It reads text, not control flow, so what a helper does out of
// sight is not seen. on-behalf.ts holds the rules that use it.
import { closing, pipesAfter, wholeCall } from "./expression.ts";
import { onlyAnswers } from "./only-answers.ts";

export const escape = (text: string) =>
  text.replaceAll(/[$()*+.?[\\\]^{|}]/gu, "\\$&");

/**
 * `source` without its comments and with every string emptied, so a comment or a string naming a
 * call is not the call. Comments go first, so an apostrophe in one opens no string.
 */
export const codeOnly = (source: string) =>
  source
    .replaceAll(/\/\*[\s\S]*?\*\//gu, "")
    .replaceAll(/(?<![:"'`\w])\/\/[^\n]*/gu, "")
    .replaceAll(/`(?:[^`\\]|\\.)*`/gu, "``")
    .replaceAll(/"(?:[^"\\\n]|\\.)*"/gu, '""')
    .replaceAll(/'(?:[^'\\\n]|\\.)*'/gu, "''");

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
      new RegExp(`\\bimplement\\(\\s*(?:[\\w$]+\\.)?${escape(name)}\\b`, "gu")
    ),
  ].map((start) => {
    const rest = source.slice(start.index + start[0].length);
    const next = rest.search(
      /\bimplement\(|^(?:export |const |let |function |class |import |\/[*/])/mu
    );
    return codeOnly(next === -1 ? rest : rest.slice(0, next));
  });

/**
 * What a handler must not do before asking, and a refusing handler must not do at all, as it reads
 * in source: call another worker (`call(`, `iii.call(`, `client.call(`), ask the person or Connect
 * (`requirePersonApproval(`, `spend(`, `thePerson(`, `theOwnChat(`), or reach a backend through a client:
 * connect's kit (`service.send(`, `.download(`), web-sessions (`session.run(`), `fetch(`, an
 * Effect `HttpClient` or `SqlClient`, any `<x>Client` service, or `.request(`, `.execute(`,
 * `.send(`, `.trigger(`, `.invoke(`, `.post(`, `.put(` on anything. It reads the handler's own
 * text, so a helper that does any of these out of sight is not seen.
 */
export const REACHES_OUT: readonly (readonly [string, RegExp])[] = [
  ["call(", /\bcall\(/u],
  ["requirePersonApproval(", /\brequirePersonApproval\(/u],
  ["spend(", /\bspend\(/u],
  ["thePerson(", /\bthePerson\(/u],
  ["theOwnChat(", /\btheOwnChat\(/u],
  ["fetch(", /\bfetch\(/u],
  [
    "a backend client (HttpClient, SqlClient, a <x>Client service)",
    /\b(?:HttpClient|SqlClient)\b|\byield\*\s+\w*Client\b/u,
  ],
  ["session.run(", /\bsession\.run\(/u],
  [
    "a backend request (.send, .download, .request, .execute, .trigger, .invoke, .post, .put)",
    /\.(?:send|sendRaw|download|request|execute|trigger|invoke|post|put)\(/u,
  ],
];

/** What `handler` does that a function which only refuses must not. */
export const reachesOut = (handler: string): string[] =>
  REACHES_OUT.flatMap(([what, pattern]) =>
    pattern.test(handler) ? [what] : []
  );

/** What only acts: another worker or a backend, not an approval or the person's own account. */
export const ACTING = REACHES_OUT.filter(
  ([what]) =>
    what !== "requirePersonApproval(" &&
    what !== "spend(" &&
    what !== "thePerson(" &&
    what !== "theOwnChat("
);

/**
 * What a handler may do before it asks for the person's approval, because it reaches nobody: take
 * the wide-event logger (`const log = yield* EvlogLogger`) and write to it (`log.set`, `log.info`,
 * `log.warn`, `log.error`), log through Effect (`Effect.log…`, `Effect.annotateCurrentSpan`), bind
 * consts from the input or from those, and decode or encode the input with a `Schema`. Nothing in
 * them may call anything else. Everything else, another `yield*` included, acts.
 */
const NO_CALL = /^[^()]*$/u;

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

/** The names a parameter list or a `const` pattern binds. */
const namesIn = (pattern: string): string[] =>
  [...pattern.matchAll(/[A-Za-z_$][\w$]*/gu)].map(([name]) => name);

/** The names a handler's own parameters bind: what "the input" is. */
const inputNames = (handler: string): string[] => {
  const params = /^\s*,\s*(?:\((?<list>[^)]*)\)|(?<one>[\w$]+))\s*=>/u.exec(
    handler
  );
  return namesIn(params?.groups?.list ?? params?.groups?.one ?? "");
};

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

/** What a check of the input must not do: run, combine or reach anything, only answer. */
const CHECK_ACTS =
  /\byield\*|\bEffect\.(?:gen|promise|tryPromise|sync|try|suspend|flatMap|andThen|tap\w*|forEach|all|run\w*|async)\b/u;

const oneLine = (text: string) =>
  text.replaceAll(/\s+/gu, " ").trim().slice(0, 80);

/**
 * `yield* <check>(<input>)`: a check the worker defines (`const <check> = (…) => …`) that only
 * answers from what it is given, such as a refusal of arguments holding a credential: every
 * `return` and every branch of it is exactly `Effect.void` or `Effect.fail(new <Failure>(…))`, and
 * nothing in it yields, runs, combines or reaches anything.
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
  const defined = new RegExp(
    `^(?:export )?const ${escape(called.check)} = [\\s\\S]*?(?=^(?:export |const |let |function |class |import |\\/[*/])|(?![\\s\\S]))`,
    "mu"
  ).exec(source)?.[0];
  return (
    defined !== undefined &&
    onlyAnswers(defined) &&
    !CHECK_ACTS.test(defined) &&
    !ACTING.some(([, pattern]) => pattern.test(defined))
  );
};

/**
 * Whether `statement` reaches nobody, given the names already bound from the input, the loggers
 * taken and the worker's source: what may come before the approval.
 */
const reachesNobody = (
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
 * What may follow the approval call in its own statement: nothing, or `.pipe(…)` of taps
 * (`Effect.tap…(…)`, such as `tapError`, which notes a refusal). Anything else (a recovery, a
 * flip, a fork, a `when`, a timeout, a race) can let a refused approval go on, so it fails,
 * whether or not it would today.
 */
const TAP = /Effect\.tap\w*/u;

/** In a handler without a generator, the rest of the handler follows too: it runs on success only. */
const SEQUENCES = /Effect\.(?:tap\w*|andThen|flatMap|map)/u;

/** What follows the approval call opening at `open`, when more than `allowed` may: the text of it. */
const followsWith = (
  statement: string,
  open: number,
  allowed: RegExp
): string | undefined => {
  const pipes = pipesAfter(statement, open);
  if (
    pipes !== undefined &&
    pipes.every((args) => args.every((arg) => wholeCall(arg, allowed)))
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
  const follows = followsWith(body, call[0].length - 1, SEQUENCES);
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
      const follows = followsWith(statement, open, TAP);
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
