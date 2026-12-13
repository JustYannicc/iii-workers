// A service reaches web-sessions::run only through its kit (`<site>.run`): the kit takes an
// approved write only as approvedWrite built it from person-approval's proof, for the account,
// steps and words it was built for. A direct call would skip that.
import type { Node } from "@babel/types";

import { callOf, nameOf, nodesWithin, placeOf, treeOf } from "./source-tree.ts";

interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/** The local names a file gives web-sessions' `run` contract. */
const runNames = (nodes: readonly Node[]): Set<string> =>
  new Set(
    nodes.flatMap((node) =>
      node.type === "ImportDeclaration" &&
      node.source.value === "web-sessions/contracts"
        ? node.specifiers.flatMap((s) =>
            s.type === "ImportSpecifier" && nameOf(s.imported) === "run"
              ? [s.local.name]
              : []
          )
        : []
    )
  );

/** The rule for one worker's source files; web-sessions itself is the kit and is not held. */
export const kitProblems = (
  worker: string,
  files: readonly SourceFile[]
): string[] =>
  worker === "web-sessions"
    ? []
    : files.flatMap(({ path, text }) => {
        const nodes = nodesWithin(treeOf(text, path));
        const run = runNames(nodes);
        return nodes.flatMap((node) => {
          const c = callOf(node);
          return c?.callee === "call" &&
            c.firstArg !== undefined &&
            run.has(c.firstArg)
            ? [
                `${path}:${placeOf(node).line}: calls web-sessions::run itself, past its kit's checks of an approved write. Fix: <site>.run(input, options) from web-sessions/site`,
              ]
            : [];
        });
      });
