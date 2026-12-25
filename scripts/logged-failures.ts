// A log line, a wide event's field or a span's attribute names a failure and never quotes it: its
// message holds the failure's fields, which are a person's words or what a service answered.
// iii-effect's `failureName(failure)` and `failureKind(cause)` say the name, and `sayingChanges`
// and `saidOnce` do by default. A failure or a cause handed to the logger whole is named by
// iii-effect (packages/iii-effect/src/logged-failures.ts). This finds a record that is given the words instead. Each file is
// read as a syntax tree (source-tree.ts). Pure, so the rule is tested without a worker on disk;
// check-worker.ts reads the workers and the packages.
//
// What it leaves out: words handed over under another name (`const why = failure.message` before
// the log, a `reason`), or by a helper of the worker's that logs.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { Node } from "@babel/types";

import { tsFiles } from "./contract-imports.ts";
import {
  UnparsedError,
  bare,
  callOf,
  nameOf,
  nodesWithin,
  parseFile,
  pathOf,
  placeOf,
  stringOf,
} from "./source-tree.ts";
import type { SourceFile } from "./trace-payloads.ts";

export const OPT_OUT_PREFIX = "// Logged in words on purpose:";

const EFFECT_LOG =
  /^(?:log(?:Fatal|Error|Warning|Info|Debug|Trace)?|annotateLogs|annotateCurrentSpan|annotateSpans|withSpan)$/u;
const LOGGER_METHOD = /^(?:debug|error|fatal|info|set|trace|warn)$/u;
const LOGGER = /^(?:log|logger|wide)$/u;
/** iii-effect's own that say a repeating call's failure. */
const SAYS = new Set(["saidOnce", "sayOnChange", "sayingChanges"]);
const EVLOG = "evlog/effect";

/** Whether the file's bare `set(…)` is evlog's, not a helper of the worker's. */
const importsSet = (program: Node): boolean =>
  nodesWithin(program).some(
    (node) =>
      node.type === "ImportDeclaration" &&
      node.source.value === EVLOG &&
      node.specifiers.some(({ local }) => local.name === "set")
  );

/** `(yield* EvlogLogger)`, the wide event's logger taken where it is used. */
const takesLogger = (node: Node): boolean => {
  const taken = bare(node);
  return (
    taken.type === "YieldExpression" &&
    pathOf(taken.argument)?.at(-1) === "EvlogLogger"
  );
};

const records = (node: Node, evlogSet: boolean): boolean => {
  const call = callOf(node);
  if (call === undefined || node.type !== "CallExpression") {
    return false;
  }
  const callee = bare(node.callee);
  if (callee.type === "MemberExpression" && takesLogger(callee.object)) {
    return LOGGER_METHOD.test(call.callee);
  }
  const [object, method] = call.path.slice(-2);
  if (call.path.length === 1) {
    return SAYS.has(call.callee) || (evlogSet && call.callee === "set");
  }
  return (
    (object === "Effect" && EFFECT_LOG.test(call.callee)) ||
    (object !== undefined &&
      LOGGER.test(object) &&
      method !== undefined &&
      LOGGER_METHOD.test(method))
  );
};

const FAILURE = /^(?:e|err|error|cause|defect|failure)$/u;
const WORDS_OF = new Set(["failureText", "messageOf"]);
const CAUSE_TEXT = /^(?:pretty|prettyErrors|squash)$/u;
const FIELD = /^(?:message|stack)$/u;
const TEXT_OF = new Set(["JSON.stringify", "String", "inspect"]);

/** The name a value ends in: `failure`, `result.failure`. */
const lastOf = (node: Node | undefined): string | undefined =>
  node === undefined ? undefined : pathOf(node)?.at(-1);

/** Whether `node` is a failure by its name, which text would quote. */
const isFailure = (node: Node | undefined): boolean =>
  FAILURE.test(lastOf(node) ?? "");

const isMember = (node: Node) =>
  node.type === "MemberExpression" || node.type === "OptionalMemberExpression";

/** The property a member names: `.message` or `["message"]`. */
const propertyOf = (node: Node): string | undefined =>
  node.type === "MemberExpression" || node.type === "OptionalMemberExpression"
    ? (stringOf(node.property) ??
      (node.computed ? undefined : nameOf(node.property)))
    : undefined;

/** What a function hands back: its body, or what its own `return`s name. */
const returnedBy = (body: Node): readonly Node[] =>
  body.type === "BlockStatement"
    ? nodesWithin(body, { intoFunctions: false }).flatMap((node) =>
        node.type === "ReturnStatement" && node.argument ? [node.argument] : []
      )
    : [body];

// Methods that answer a yes, a no or a number about a text, none of its words.
const ASKS =
  /^(?:byteLength|endsWith|has|includes|indexOf|localeCompare|search|startsWith|test)$/u;

/** What a call is given, and what its method is called on. */
const givenTo = (node: Node): readonly Node[] => {
  if (
    node.type !== "CallExpression" &&
    node.type !== "OptionalCallExpression"
  ) {
    return [];
  }
  const callee = bare(node.callee);
  if (
    callee.type !== "MemberExpression" &&
    callee.type !== "OptionalMemberExpression"
  ) {
    return node.arguments;
  }
  return ASKS.test(propertyOf(callee) ?? "")
    ? []
    : [callee.object, ...node.arguments];
};

/** What `lines[0]` is taken from: a part of a text is still its words. */
const indexedIn = (node: Node): readonly Node[] =>
  (node.type === "MemberExpression" ||
    node.type === "OptionalMemberExpression") &&
  node.computed &&
  node.property.type === "NumericLiteral"
    ? [node.object]
    : [];

/** The values a list or an object is made of. */
const membersOf = (node: Node): readonly Node[] => {
  if (node.type === "ObjectExpression") {
    return node.properties;
  }
  if (node.type === "ArrayExpression") {
    return node.elements.filter((each) => each !== null);
  }
  if (node.type === "ObjectProperty") {
    return [node.value];
  }
  return node.type === "SpreadElement" ? [node.argument] : [];
};

/** The values a text is put together from, or a choice is made between. */
const operandsOf = (node: Node): readonly Node[] => {
  if (node.type === "TemplateLiteral") {
    return node.expressions;
  }
  if (node.type === "ConditionalExpression") {
    return [node.consequent, node.alternate];
  }
  return node.type === "LogicalExpression" ||
    (node.type === "BinaryExpression" && node.operator === "+")
    ? [node.left, node.right]
    : [];
};

/**
 * The values that go into what `node` comes to. A value that is only compared, or read through to
 * another field, goes nowhere.
 */
const partsOf = (node: Node): readonly Node[] =>
  node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression"
    ? returnedBy(node.body)
    : [
        ...operandsOf(node),
        ...membersOf(node),
        ...givenTo(node),
        ...indexedIn(node),
      ];

/** A failure's words taken by a call: `String(error)`, `error.toString()`, `Cause.pretty(cause)`. */
const wordsOfCall = (node: Node): string | undefined => {
  const call = callOf(node);
  if (call === undefined) {
    return undefined;
  }
  const name = call.path.join(".");
  if (TEXT_OF.has(name)) {
    return isFailure(call.args[0])
      ? `${name}(${lastOf(call.args[0]) ?? "…"})`
      : undefined;
  }
  if (call.callee === "toString" && FAILURE.test(call.path.at(-2) ?? "")) {
    return `${call.path.join(".")}()`;
  }
  if (call.path[0] === "Cause" && CAUSE_TEXT.test(call.callee)) {
    return `Cause.${call.callee}(…)`;
  }
  return WORDS_OF.has(call.callee) ? `${call.callee}(…)` : undefined;
};

/** What `node` is of a failure's words, as the problem says it; undefined when it is none. */
const wordsIn = (node: Node): string | undefined => {
  if (isMember(node)) {
    const property = propertyOf(node);
    return property !== undefined && FIELD.test(property)
      ? (pathOf(node)?.join(".") ?? `….${property}`)
      : undefined;
  }
  if (node.type === "ObjectProperty") {
    return nameOf(node.key) === "say" && stringOf(node.value) === "message"
      ? 'say: "message"'
      : undefined;
  }
  // `({ message }) => Effect.logWarning(message)`: taken out of the failure before the line.
  if (nameOf(node) === "message") {
    return "message";
  }
  const joined =
    node.type === "TemplateLiteral" || node.type === "BinaryExpression"
      ? partsOf(node).map(bare).find(isFailure)
      : undefined;
  return joined === undefined
    ? wordsOfCall(node)
    : `${lastOf(joined) ?? "…"} in text`;
};

/** Every place in what `given` comes to that is a failure's words. */
const wordsWithin = (given: Node): readonly (readonly [number, string])[] => {
  const node = bare(given);
  const words = wordsIn(node);
  return words === undefined
    ? partsOf(node).flatMap(wordsWithin)
    : [[placeOf(node).line, words]];
};

const FIX = `Fix: say its name, with failureName(failure) or failureKind(cause) from iii-effect; words the worker itself wrote, which hold nothing of a person's or a service's, may stay with "${OPT_OUT_PREFIX} <why>" on the line above`;

const fileProblems = (file: SourceFile): string[] => {
  const tree = parseFile(file.path, file.text);
  if (tree instanceof UnparsedError) {
    return [`${tree.message}, so what it logs cannot be read`];
  }
  const lines = file.text.split("\n");
  const found = new Map<number, string>();
  const evlogSet = importsSet(tree.program);
  for (const record of nodesWithin(tree.program)) {
    if (record.type !== "CallExpression" || !records(record, evlogSet)) {
      continue;
    }
    const { line } = placeOf(record);
    const above = lines[line - 2]?.trim() ?? "";
    if (!above.startsWith(OPT_OUT_PREFIX)) {
      for (const [at, words] of record.arguments.flatMap(wordsWithin)) {
        found.set(at, `\`${words}\``);
      }
    } else if (above.slice(OPT_OUT_PREFIX.length).trim() === "") {
      found.set(line, "an opt-out that does not say why");
    }
  }
  return [...found].map(
    ([line, words]) =>
      `${file.path}:${line} puts ${words} on a record, and a failure's words can hold a person's. ${FIX}`
  );
};

const TESTING = /^src\/testing(?:\.ts$|\/)/u;

/** The problems in one worker's or package's `src/` files; its testing entry is no worker's. */
export const loggedFailureProblems = (files: readonly SourceFile[]): string[] =>
  files.filter((file) => !TESTING.test(file.path)).flatMap(fileProblems);

/** Where iii-effect does the naming: the loggers it stands in front of are handed the words here. */
const NAMES_FAILURES =
  /^packages\/iii-effect\/src\/(?:logged-failures|said-once|wide-event)\.ts:/u;

/** The same for every package, each problem with its folder. */
export const packageLogProblems = (root: string): string[] =>
  readdirSync(path.join(root, "packages")).flatMap((name) => {
    const dir = path.join(root, "packages", name);
    return loggedFailureProblems(
      tsFiles(path.join(dir, "src")).map((file) => ({
        path: path.relative(dir, file).split(path.sep).join("/"),
        text: readFileSync(file, "utf-8"),
      }))
    )
      .map((problem) => `packages/${name}/${problem}`)
      .filter((problem) => !NAMES_FAILURES.test(problem));
  });
