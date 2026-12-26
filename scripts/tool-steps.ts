// A function that calls its service's own tools (connect/tools) can be run again from its start,
// when the service asks the person in the middle of it. So each such function has a test that asks at
// every one of its steps and fails when something that must happen once happens twice
// (`askedAtEveryStep(<contract>, …)` from connect/testing). And only the kit asks
// connect::call-tool: it holds a function to its last call, which a call past it would not. Pure,
// so the rules are tested without a worker on disk; check-worker.ts reads the workers.
//
// What it cannot see, as connect's README says: an id put together from parts, a module loaded by a
// dynamic import, and what a test's input does not make its function do.
//
// What it reads: a use of the kit's `callTool`, by that name, in a handler of `implement(…)` or in a
// function of the worker's own it reaches (reached.ts). A use no handler reaches fails too, so none
// goes unseen: behind a service a handler yields, say.
import type { Node } from "@babel/types";

import { reachedFrom, scopeOf } from "./reached.ts";
import type { SourceFile } from "./reached.ts";
import { handlersOf } from "./source-tree-defs.ts";
import {
  callsWithin,
  nameOf,
  nodesWithin,
  placeOf,
  stringOf,
  treeOf,
} from "./source-tree.ts";
import type { Range } from "./source-tree.ts";

const HELPER = "askedAtEveryStep";
const TOOL = "callTool";

/** A use of the kit's method: called, handed on or taken out of the kit, however it is written. */
const isToolUse = (node: Node): boolean =>
  (node.type === "MemberExpression" &&
    (nameOf(node.property) === TOOL ||
      (node.property.type === "StringLiteral" &&
        node.property.value === TOOL))) ||
  (node.type === "ObjectPattern" &&
    node.properties.some(
      (each) => each.type === "ObjectProperty" && nameOf(each.key) === TOOL
    ));

/** connect::call-tool's id, as a string in code. */
const ID = "connect::call-tool";
const CONTRACTS = "connect/contracts";

/**
 * Whether a statement takes connect::call-tool's contract out of connect's contracts, for this file
 * or for others: by its name, with everything beside it, or handed on.
 */
const takesContract = (node: Node): boolean => {
  if (node.type === "ExportAllDeclaration") {
    return node.source.value === CONTRACTS;
  }
  if (
    (node.type !== "ImportDeclaration" &&
      node.type !== "ExportNamedDeclaration") ||
    node.source?.value !== CONTRACTS
  ) {
    return false;
  }
  return node.specifiers.some((each) => {
    if (each.type === "ImportSpecifier") {
      return (nameOf(each.imported) ?? stringOf(each.imported)) === TOOL;
    }
    if (each.type === "ExportSpecifier") {
      // What `export { callTool as door } from` calls it there, before the `as`.
      const { local: taken } = each;
      return nameOf(taken) === TOOL;
    }
    return each.type !== "ImportDefaultSpecifier";
  });
};

/** Where a worker asks connect::call-tool past the kit. */
const pastTheKit = (sources: readonly SourceFile[]) =>
  sources.flatMap(({ path, text }) =>
    (text.includes(CONTRACTS) || text.includes(ID)) &&
    nodesWithin(treeOf(text, path).program).some(
      (node) => takesContract(node) || stringOf(node) === ID
    )
      ? [
          `${path} asks connect::call-tool itself, past the kit that holds a function to doing a thing once. Fix: defineTools from connect/tools, and its callTool; what else it needs of connect/contracts, imported by name`,
        ]
      : []
  );

const SKIPS = new Set(["skip", "skipIf", "todo", "runIf", "fails"]);

/** Whether a call declares a test: `test(…)`, `it(…)`, `test.each(…)(…)`. */
const isTest = (node: Node): boolean => {
  if (node.type !== "CallExpression") {
    return false;
  }
  const first = nodesWithin(node.callee, { intoFunctions: false }).find(
    (each) => each.type === "Identifier"
  );
  return first?.type === "Identifier" && /^(?:it|test)$/u.test(first.name);
};

/** An option of a test that skips it: `{ skip: true }`, or by a value only the run knows. */
const isSkipOption = (node: Node): boolean =>
  node.type === "ObjectProperty" &&
  SKIPS.has(nameOf(node.key) ?? stringOf(node.key) ?? "") &&
  !(node.value.type === "BooleanLiteral" && !node.value.value);

/**
 * Whether a call declares a test, or a group of them, that does not run or need not pass: by how it
 * is declared, by its options, or by a `skip()` in its body.
 */
const isSkipped = (node: Node): boolean =>
  node.type === "CallExpression" &&
  (nodesWithin(node.callee, { intoFunctions: false }).some(
    (each) =>
      each.type === "MemberExpression" && SKIPS.has(nameOf(each.property) ?? "")
  ) ||
    node.arguments.some(
      (each) =>
        each.type === "ObjectExpression" && each.properties.some(isSkipOption)
    ) ||
    (isTest(node) && callsWithin(node).some((call) => SKIPS.has(call.callee))));

/** What waits for a call it holds: an `await`, a `return`, or an arrow function that is its value. */
const waits = (node: Node): boolean =>
  node.type === "AwaitExpression" ||
  node.type === "ReturnStatement" ||
  (node.type === "ArrowFunctionExpression" &&
    node.body.type !== "BlockStatement");

const holds =
  (call: Range) =>
  (node: Node): boolean =>
    (node.start ?? 0) < call.start && call.end <= (node.end ?? 0);

/** The contracts a worker's tests ask at every step, in a test that runs. */
const askedIn = (tests: readonly SourceFile[]): ReadonlySet<string> =>
  new Set(
    tests.flatMap(({ path, text }) => {
      if (!text.includes(HELPER)) {
        return [];
      }
      const { program } = treeOf(text, path);
      const nodes = nodesWithin(program);
      const skipped = nodes.filter(isSkipped);
      const running = nodes.filter(isTest);
      const waiting = nodes.filter(waits);
      return callsWithin(program).flatMap((call) =>
        call.callee === HELPER &&
        call.firstArg !== undefined &&
        running.some(holds(call)) &&
        waiting.some(holds(call)) &&
        !skipped.some(holds(call))
          ? [call.firstArg]
          : []
      );
    })
  );

/** The rule for one worker: its source files and its tests. Connect's own kit is not held. */
export const toolStepProblems = (
  worker: string,
  sources: readonly SourceFile[],
  tests: readonly SourceFile[]
): string[] => {
  if (worker === "connect") {
    return [];
  }
  const past = pastTheKit(sources);
  const scopes = new Map(sources.map((file) => [file.path, scopeOf(file)]));
  const uses = [...scopes.values()].flatMap((scope) =>
    nodesWithin(scope.root)
      .filter(isToolUse)
      .map((node) => ({ node, scope }))
  );
  if (uses.length === 0) {
    return past;
  }
  const asked = askedIn(tests);
  const reached = new Set<Node>();
  const untested = sources.flatMap((file) => {
    const scope = scopes.get(file.path);
    if (scope === undefined) {
      return [];
    }
    return handlersOf(file.text, file.path).flatMap(({ contract, node }) => {
      // The handler's node is this parse's own; what it reaches is in the scopes' trees.
      const here = nodesWithin(scope.root).find(
        (each) => each.start === node.start && each.end === node.end
      );
      const found = reachedFrom(here ?? node, scope, scopes, isToolUse);
      for (const each of found) {
        reached.add(each.node);
      }
      return found.length === 0 || asked.has(contract)
        ? []
        : [
            `${file.path}: ${contract} calls the service's tools, and no test asks at every one of its steps. Fix: in tests/, await ${HELPER}(${contract}, <input>, { answer, published, tools, world }) from connect/testing, as workers/gmail/tests/tools.test.ts does`,
          ];
    });
  });
  const unseen = uses.flatMap(({ node, scope }) =>
    reached.has(node)
      ? []
      : [
          `${scope.path}:${placeOf(node).line}: ${TOOL} is used where no handler of the worker's reaches it by name, so no test can be asked of it. Fix: call it from a function the handler calls`,
        ]
  );
  return [...past, ...untested, ...unseen];
};
