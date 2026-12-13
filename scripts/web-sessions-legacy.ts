// web-sessions' old write path (`legacy: true` on a run's intent): the services that drove a site
// before writes took person-approval's proof keep it until each moves to `approvedWrite`. The list
// only shrinks: no worker joins it, and a worker that no longer uses the old path comes off it.
// A service reaches web-sessions::run through its kit (`<site>.run`), which refuses an old-path
// write that acts without the proof its handler asked for; a direct call would skip that.
import type { Node } from "@babel/types";

import { nameOf, nodesWithin, placeOf, treeOf } from "./source-tree.ts";

/** The workers on the old path. Remove a worker when it moves; never add one. */
export const LEGACY: readonly string[] = [];

/** Every worker that was ever on the list; the list stays within it. */
export const EVER: readonly string[] = ["audible", "linkedin", "luma"];

interface SourceFile {
  readonly path: string;
  readonly text: string;
}

const fromWebSessions = (node: Node) =>
  node.type === "ImportDeclaration" &&
  node.source.value.startsWith("web-sessions/");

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

const legacyKey = (node: Node) =>
  (node.type === "ObjectProperty" || node.type === "ObjectMethod") &&
  !node.computed &&
  nameOf(node.key) === "legacy";

/** Where a file uses the old path, and where it calls web-sessions::run outside the kit. */
const usesIn = ({ path, text }: SourceFile) => {
  const nodes = nodesWithin(treeOf(text, path));
  const run = runNames(nodes);
  const at = (node: Node) => `${path}:${placeOf(node).line}`;
  return {
    // An intent is often built in a file that imports nothing of web-sessions itself.
    onSite: nodes.some(fromWebSessions),
    direct: nodes.flatMap((node) =>
      node.type === "CallExpression" &&
      nameOf(node.callee) === "call" &&
      node.arguments[0]?.type === "Identifier" &&
      run.has(node.arguments[0].name)
        ? [at(node)]
        : []
    ),
    legacy: nodes.flatMap((node) => (legacyKey(node) ? [at(node)] : [])),
  };
};

/** The rule for one worker's source files; web-sessions itself is the kit and is not held. */
export const legacyProblems = (
  worker: string,
  files: readonly SourceFile[],
  listed: readonly string[] = LEGACY
): string[] => {
  if (worker === "web-sessions") {
    return [];
  }
  const uses = files.map(usesIn);
  // A `legacy` key in a worker that never imports web-sessions is something else's.
  const legacy = uses.some((u) => u.onSite)
    ? uses.flatMap((u) => u.legacy)
    : [];
  const direct = uses.flatMap((u) => u.direct);
  const onList = listed.includes(worker);
  const who =
    listed.length === 0
      ? "which no worker uses any more"
      : `which only ${listed.join(", ")} may use until each moves`;
  return [
    ...direct.map(
      (at) =>
        `${at}: calls web-sessions::run itself, past its kit's check of a write's proof. Fix: <site>.run(input, options) from web-sessions/site`
    ),
    ...(legacy.length > 0 && !onList
      ? [
          `${legacy[0]}: drives web-sessions' old write path (legacy), ${who}. Fix: a commit step and approvedWrite(<the approval its handler asked for>, …), as web-sessions' README says under Writes`,
        ]
      : []),
    ...(legacy.length === 0 && onList
      ? [
          `${worker} no longer uses web-sessions' old write path. Fix: take it off LEGACY in scripts/web-sessions-legacy.ts`,
        ]
      : []),
  ];
};
