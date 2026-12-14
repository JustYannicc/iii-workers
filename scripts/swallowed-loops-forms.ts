// The shapes swallowed-loops-scan.ts looks for in a syntax tree, one node at a time: what repeats
// (and which of its parts run on every turn), what swallows a failure, and what says one. Names are
// read as written (`Effect.ignore`, `Stream.runForEach`), as source-tree.ts reads them.
import type { NodePath } from "@babel/traverse";
import type { Node } from "@babel/types";

import { child, children, isFunction, returnsIn } from "./request-path-ast.ts";

/** `Effect.<name>` or `Stream.<name>`, as a member expression: `Effect.ignore`. */
export const memberOf = (node: Node | null | undefined): string | undefined => {
  if (
    node?.type !== "MemberExpression" ||
    node.computed ||
    node.object.type !== "Identifier" ||
    node.property.type !== "Identifier"
  ) {
    return undefined;
  }
  return `${node.object.name}.${node.property.name}`;
};

/** The member a call calls, `Effect.repeat(…)` → `Effect.repeat`. */
export const calleeOf = (node: Node | null | undefined): string | undefined =>
  node?.type === "CallExpression" ? memberOf(node.callee) : undefined;

const isOptions = (node: Node | undefined) =>
  node === undefined || node.type === "ObjectExpression";

/** The subject and steps of a pipe: `x.pipe(a, b)`, or `pipe(x, a, b)`. */
export const pipeOf = (
  at: NodePath
): { subject: NodePath; steps: NodePath[] } | undefined => {
  const { node } = at;
  if (node.type !== "CallExpression") {
    return undefined;
  }
  const args = children(at, "arguments");
  const callee = child(at, "callee");
  if (
    node.callee.type === "MemberExpression" &&
    !node.callee.computed &&
    node.callee.property.type === "Identifier" &&
    node.callee.property.name === "pipe"
  ) {
    const subject = callee === undefined ? undefined : child(callee, "object");
    return subject === undefined ? undefined : { steps: args, subject };
  }
  if (node.callee.type === "Identifier" && node.callee.name === "pipe") {
    const [subject, ...steps] = args;
    return subject === undefined ? undefined : { steps, subject };
  }
  return undefined;
};

/** A pipe step that repeats what comes before it: `Effect.forever`, `Effect.repeat(…)`, `Effect.schedule(…)`. */
export const repeatsStep = (step: Node): boolean => {
  if (memberOf(step) === "Effect.forever") {
    return true;
  }
  if (step.type !== "CallExpression") {
    return false;
  }
  const callee = calleeOf(step);
  if (callee === "Effect.forever") {
    return isOptions(step.arguments[0]);
  }
  return (
    (callee === "Effect.repeat" || callee === "Effect.schedule") &&
    step.arguments.length === 1
  );
};

/** What `Effect.forever(e)`, `Effect.repeat(e, …)` or `Effect.schedule(e, …)` runs on every turn. */
export const repeatedSubject = (at: NodePath): NodePath | undefined => {
  const callee = calleeOf(at.node);
  const [first, second] = children(at, "arguments");
  if (first === undefined) {
    return undefined;
  }
  if (callee === "Effect.forever") {
    return isOptions(first.node) ? undefined : first;
  }
  return (callee === "Effect.repeat" || callee === "Effect.schedule") &&
    second !== undefined
    ? first
    : undefined;
};

/** A loop that runs until something leaves it: `for (;;)`, `while (true)`, `do … while (true)`. */
export const isEndless = (node: Node): boolean => {
  if (node.type === "ForStatement") {
    return node.test === null || node.test === undefined;
  }
  return (
    (node.type === "WhileStatement" || node.type === "DoWhileStatement") &&
    node.test.type === "BooleanLiteral" &&
    node.test.value
  );
};

/** Whether a statement is inside a generator handed to `Effect.gen`, and not in a function nested in it. */
export const inEffectGen = (at: NodePath): boolean => {
  const fn = at.getFunctionParent();
  const { node } = fn ?? {};
  if (fn === null || node === undefined || !("generator" in node)) {
    return false;
  }
  if (node.generator !== true) {
    return false;
  }
  return calleeOf(fn.parent) === "Effect.gen";
};

const TAPS = new Set([
  "Effect.tapError",
  "Effect.tapErrorTag",
  "Effect.tapCause",
  "Effect.tapCauseIf",
  "Effect.tapCauseFilter",
  "Effect.tapDefect",
]);

/** A pipe step that says a failure: `Effect.tapError(…)`, `Effect.tapCause(…)`. */
export const saysStep = (step: Node): boolean => TAPS.has(calleeOf(step) ?? "");

/** What a value is that a handler hands back without saying anything: `Effect.void`, `Effect.succeed(x)`, a literal. */
const isQuietValue = (node: Node): boolean => {
  const member = memberOf(node);
  if (member === "Effect.void" || member === "Effect.succeedNone") {
    return true;
  }
  const callee = calleeOf(node);
  if (callee === "Effect.succeed" || callee === "Effect.succeedSome") {
    return true;
  }
  return (
    node.type === "StringLiteral" ||
    node.type === "NumericLiteral" ||
    node.type === "BooleanLiteral" ||
    node.type === "NullLiteral" ||
    node.type === "TemplateLiteral" ||
    node.type === "ObjectExpression" ||
    node.type === "ArrayExpression" ||
    (node.type === "Identifier" && node.name === "undefined") ||
    ((node.type === "TSAsExpression" ||
      node.type === "TSSatisfiesExpression") &&
      isQuietValue(node.expression))
  );
};

/** A handler that only hands back a value: `() => Effect.void`, `() => Effect.succeed(x)`, `() => {}`. */
export const isQuietHandler = (handler: NodePath | undefined): boolean => {
  const node: Node | undefined = handler?.node ?? undefined;
  if (
    handler === undefined ||
    node === undefined ||
    !(isFunction(node) || node.type === "ObjectMethod")
  ) {
    return false;
  }
  const body = child(handler, "body");
  if (body?.node.type === "BlockStatement" && body.node.body.length === 0) {
    return true;
  }
  if (
    body?.node.type === "BlockStatement" &&
    body.node.body.some((statement) => statement.type !== "ReturnStatement")
  ) {
    return false;
  }
  const returned = returnsIn(handler);
  return (
    returned.length > 0 && returned.every((each) => isQuietValue(each.node))
  );
};

const CATCHES = new Set([
  "Effect.catch",
  "Effect.catchAll",
  "Effect.catchCause",
  "Effect.catchTag",
]);

/** Whether `Effect.ignore`'s options log what it drops: `{ log: true }`, `{ log: "Warn" }`. */
const logs = (options: Node | undefined): boolean =>
  options?.type === "ObjectExpression" &&
  options.properties.some(
    (property) =>
      property.type === "ObjectProperty" &&
      property.key.type === "Identifier" &&
      property.key.name === "log" &&
      !(property.value.type === "BooleanLiteral" && !property.value.value)
  );

const QUIET_MEMBERS = new Set([
  "Effect.ignore",
  "Effect.ignoreCause",
  "Effect.option",
]);

/** Whether `Effect.catchTags({ … })` hands back a value saying nothing for any tag. */
const quietCase = (cases: NodePath | undefined): boolean =>
  cases !== undefined &&
  children(cases, "properties").some((property) =>
    isQuietHandler(
      property.node.type === "ObjectProperty"
        ? child(property, "value")
        : property
    )
  );

/** The swallow a called pipe step is, by its member and arguments. */
const swallowCalled = (callee: string, args: NodePath[]): boolean => {
  if (callee === "Effect.ignore" || callee === "Effect.ignoreCause") {
    return args.length <= 1 && isOptions(args[0]?.node) && !logs(args[0]?.node);
  }
  if (callee === "Effect.orElseSucceed") {
    return args.length === 1;
  }
  if (CATCHES.has(callee) || callee === "Effect.orElse") {
    return isQuietHandler(args.at(-1));
  }
  return callee === "Effect.catchTags" && quietCase(args[0]);
};

/** The name of a pipe step that swallows its subject's failure saying nothing, else none. */
export const swallowStep = (step: NodePath): string | undefined => {
  const { node } = step;
  const member = memberOf(node);
  if (member !== undefined && QUIET_MEMBERS.has(member)) {
    return member;
  }
  const callee = calleeOf(node);
  return callee !== undefined &&
    swallowCalled(callee, children(step, "arguments"))
    ? callee
    : undefined;
};

/** The data-first forms: `Effect.ignore(x)`, `Effect.catch(x, () => Effect.void)`; the swallow's name and its subject. */
export const swallowCall = (
  at: NodePath
): { name: string; subject: NodePath } | undefined => {
  const callee = calleeOf(at.node);
  const args = children(at, "arguments");
  const [subject, ...rest] = args;
  if (
    callee === undefined ||
    subject === undefined ||
    isOptions(subject.node)
  ) {
    return undefined;
  }
  if (callee === "Effect.ignore" || callee === "Effect.ignoreCause") {
    return logs(rest[0]?.node) ? undefined : { name: callee, subject };
  }
  if (callee === "Effect.option" && rest.length === 0) {
    return { name: callee, subject };
  }
  if (callee === "Effect.orElseSucceed" && rest.length === 1) {
    return { name: callee, subject };
  }
  const quiet =
    (CATCHES.has(callee) || callee === "Effect.orElse") &&
    rest.length >= (callee === "Effect.catchTag" ? 2 : 1) &&
    isQuietHandler(rest.at(-1));
  return quiet ? { name: callee, subject } : undefined;
};
