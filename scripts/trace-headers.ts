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
  nodesWithin,
  parseFile,
  pathOf,
  placeOf,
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

/** A string the code spells out whole: a literal, a template or a `+` of them, else undefined. */
const spelled = (node: Node): string | undefined => {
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
  if (node.type === "MemberExpression") {
    const path = pathOf(node) ?? [];
    const last = path.at(-1);
    if (
      path.includes("propagation") &&
      last !== undefined &&
      PROPAGATION_WRITES.has(last)
    ) {
      return path.join(".");
    }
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
