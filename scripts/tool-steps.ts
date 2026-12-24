// A function that calls its service's own tools (connect/tools) can be run again from its start,
// when the service asks the person in the middle of it. So each such function has a test that asks at
// every one of its steps and fails when something that must happen once happens twice
// (`askedAtEveryStep(<contract>, …)` from connect/testing). And only the kit asks
// connect::call-tool: it holds a function to its last call, which a call past it would not. Pure,
// so the rules are tested without a worker on disk; check-worker.ts reads the workers.
//
// What it reads: a use of the kit's `callTool`, by that name, in a handler of `implement(…)` or in a
// function of the worker's own it reaches (reached.ts). A use no handler reaches fails too, so none
// goes unseen: behind a service a handler yields, say.
import type { Node } from "@babel/types";

import { commentsOut } from "./code-text.ts";
import { reachedFrom, scopeOf } from "./reached.ts";
import type { SourceFile } from "./reached.ts";
import { handlersOf } from "./source-tree-defs.ts";
import {
  callsWithin,
  nameOf,
  nodesWithin,
  placeOf,
  treeOf,
} from "./source-tree.ts";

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
const ID = /(?<quote>["'`])connect::call-tool\k<quote>/u;
/** Its contract, taken from connect's contracts by name. */
const CONTRACT =
  /\bimport\s*\{[^}]*\bcallTool\b[^}]*\}\s*from\s*["']connect\/contracts["']/u;

/** Where a worker asks connect::call-tool past the kit. */
const pastTheKit = (sources: readonly SourceFile[]) =>
  sources.flatMap(({ path, text }) =>
    CONTRACT.test(commentsOut(text)) || ID.test(commentsOut(text))
      ? [
          `${path} asks connect::call-tool itself, past the kit that holds a function to doing a thing once. Fix: defineTools from connect/tools, and its callTool`,
        ]
      : []
  );

/** The contracts a worker's tests ask at every step. */
const askedIn = (tests: readonly SourceFile[]): ReadonlySet<string> =>
  new Set(
    tests.flatMap(({ path, text }) =>
      text.includes(HELPER)
        ? callsWithin(treeOf(text, path).program).flatMap((call) =>
            call.callee === HELPER && call.firstArg !== undefined
              ? [call.firstArg]
              : []
          )
        : []
    )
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
