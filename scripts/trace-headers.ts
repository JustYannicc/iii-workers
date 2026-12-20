// A worker's requests out of the engine carry no trace context: `layer()` from iii-effect turns
// Effect's trace headers off and the SDK's fetch patch off for every worker
// (packages/iii-effect/src/trace-headers.ts). A worker that names one of these builds its own way
// around that: turning propagation back on, forwarding baggage, setting up the SDK's telemetry or
// connecting itself, injecting OpenTelemetry's context into a carrier, or writing the headers by
// hand. Each file is read as a syntax tree (source-tree.ts), so a comment is never code and a
// string is never cut short. Pure, so the rule is tested without a worker on disk; check-worker.ts
// reads the workers.
//
// What it leaves out: a name it cannot read without running the code (a header name built from a
// variable, `headers[name]`), and a module that does the same under another name.
import type { Node } from "@babel/types";

import {
  UnparsedError,
  bare,
  nodesWithin,
  parseFile,
  pathOf,
  placeOf,
  stringOf,
} from "./source-tree.ts";
import type { SourceFile } from "./trace-payloads.ts";

/** Names that put `traceparent`, `b3` or `baggage` back on a request out, or route around `layer()`. */
const AROUND_THE_SEAM = new Set([
  "HttpTraceContext",
  "TracerPropagationEnabled",
  "fetchInstrumentationEnabled",
  "initOtel",
  "injectBaggage",
  "injectTraceparent",
  "patchGlobalFetch",
  "registerWorker",
  "withBaggage",
]);

/** OpenTelemetry's own way to write the headers: `propagation.inject(context, carrier)`. */
const PROPAGATION_WRITES = new Set(["inject", "setGlobalPropagator"]);

/** The trace headers' names, in any case. */
const HEADER = /^(?:traceparent|tracestate|baggage|b3|x-b3-[a-z]+)$/iu;

/** A key or property written as a name: `{ baggage: b }`, `{ baggage }`, `headers.baggage`. */
const keyName = (node: Node): string | undefined => {
  if (
    (node.type === "ObjectProperty" || node.type === "ObjectMethod") &&
    !node.computed &&
    node.key.type === "Identifier"
  ) {
    return node.key.name;
  }
  if (
    (node.type === "MemberExpression" ||
      node.type === "OptionalMemberExpression") &&
    !node.computed &&
    node.property.type === "Identifier"
  ) {
    return node.property.name;
  }
  return undefined;
};

/** Read only literal character codes. Never execute a worker's expressions. */
const characters = (args: readonly Node[]): string | undefined => {
  let text = "";
  for (const arg of args) {
    const code = bare(arg);
    if (code.type !== "NumericLiteral" || !Number.isFinite(code.value)) {
      return undefined;
    }
    text += String.fromCodePoint(Math.trunc(code.value) % 65_536);
  }
  return text;
};

/** A string the code spells out whole, including pieces joined at the call site. */
const spelled = (expression: Node): string | undefined => {
  const node = bare(expression);
  if (node.type === "CallExpression") {
    const callee = bare(node.callee);
    if (pathOf(callee)?.join(".") === "String.fromCharCode") {
      return characters(node.arguments);
    }
    if (callee.type === "MemberExpression" && keyName(callee) === "join") {
      const array = bare(callee.object);
      const [separator] = node.arguments;
      const glue = separator === undefined ? "," : spelled(separator);
      if (array.type === "ArrayExpression" && glue !== undefined) {
        const parts = array.elements.map((part) =>
          part === null ? "" : spelled(part)
        );
        return parts.includes(undefined) ? undefined : parts.join(glue);
      }
    }
  }
  if (node.type === "StringLiteral") {
    return node.value;
  }
  if (node.type === "TemplateLiteral") {
    const parts = node.expressions.map((part) => spelled(part));
    if (parts.some((part) => part === undefined)) {
      return undefined;
    }
    return node.quasis
      .map((quasi, index) => `${quasi.value.cooked ?? ""}${parts[index] ?? ""}`)
      .join("");
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = spelled(node.left);
    const right = spelled(node.right);
    return left === undefined || right === undefined
      ? undefined
      : `${left}${right}`;
  }
  return undefined;
};

const propagationWrite = (
  source: Node,
  method: string | undefined
): string | undefined => {
  if (method === undefined || !PROPAGATION_WRITES.has(method)) {
    return undefined;
  }
  const path = pathOf(source);
  if (path?.includes("propagation") === true) {
    return [...path, method].join(".");
  }
  const object = bare(source);
  if (
    object.type === "NewExpression" &&
    pathOf(object.callee)?.at(-1) === "W3CTraceContextPropagator"
  ) {
    return `W3CTraceContextPropagator.${method}`;
  }
  return undefined;
};

const propagationOf = (node: Node): string | undefined => {
  if (
    node.type === "MemberExpression" ||
    node.type === "OptionalMemberExpression"
  ) {
    return propagationWrite(
      node.object,
      keyName(node) ?? stringOf(node.property)
    );
  }
  if (
    node.type === "VariableDeclarator" &&
    node.id.type === "ObjectPattern" &&
    node.init !== undefined &&
    node.init !== null
  ) {
    for (const property of node.id.properties) {
      if (property.type === "ObjectProperty") {
        const name = propagationWrite(
          node.init,
          keyName(property) ?? stringOf(property.key)
        );
        if (name !== undefined) {
          return name;
        }
      }
    }
  }
  return undefined;
};

/** What the node names that can send trace context, as the problem says it; else undefined. */
const named = (node: Node): string | undefined => {
  if (node.type === "Identifier" && AROUND_THE_SEAM.has(node.name)) {
    return node.name;
  }
  if (
    node.type === "ImportSpecifier" &&
    node.imported.type === "Identifier" &&
    node.imported.name === "propagation"
  ) {
    return "propagation";
  }
  const write = propagationOf(node);
  if (write !== undefined) {
    return write;
  }
  const key = keyName(node);
  if (key !== undefined && HEADER.test(key)) {
    return key;
  }
  const text = spelled(node);
  return text !== undefined && HEADER.test(text) ? `"${text}"` : undefined;
};

const FIX =
  "which can send trace context or a caller's baggage to the hosts the worker calls. Fix: make requests with the HttpClient the worker's layer provides and connect with `layer()` from iii-effect, which keep both off (packages/iii-effect/src/trace-headers.ts)";

/** The problems in one file: the first name on each line that can send trace context. */
const fileProblems = (file: SourceFile): string[] => {
  const tree = parseFile(file.path, file.text);
  if (tree instanceof UnparsedError) {
    return [
      `${tree.message}, so whether it sends trace context cannot be read. Fix: make the file parse`,
    ];
  }
  const byLine = new Map<number, string>();
  for (const node of nodesWithin(tree.program)) {
    const name = named(node);
    const { line } = placeOf(node);
    if (name !== undefined && !byLine.has(line)) {
      byLine.set(line, name);
    }
  }
  return [...byLine].map(
    ([line, name]) => `${file.path}:${line} names \`${name}\`, ${FIX}`
  );
};

/** The problems in one worker's `src/` files. */
export const traceHeaderProblems = (files: readonly SourceFile[]): string[] =>
  files.flatMap(fileProblems);
