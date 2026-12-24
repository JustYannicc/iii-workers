// A json write in a person's name goes only as the request the person approved. In a worker that
// drives a site through web-sessions, the handler of a function marked "spends", "sends",
// "acts_physically" or "deletes_for_good" (without `calledBy`), and every function of the worker's
// own it reaches (in its file, or through a relative import), makes no json call but a GET written
// as such, or one given what `approvedJson` built. A call behind a service (a Context the handler
// yields) is not followed: such a worker is listed in JSON_UNBOUND until it moves, and the list
// only shrinks.
import type { Node } from "@babel/types";

import type { ActsFor } from "./on-behalf.ts";
import { reachedFrom, scopeOf } from "./reached.ts";
import type { SourceFile } from "./reached.ts";
import { handlersOf } from "./source-tree-defs.ts";
import {
  callOf,
  nameOf,
  nodesWithin,
  placeOf,
  stringOf,
} from "./source-tree.ts";

/** Workers whose json writes in a person's name are not bound yet. Remove one when it moves. */
export const JSON_UNBOUND: readonly string[] = [];

/** Every worker that was ever on the list; the list stays within it. */
export const JSON_UNBOUND_EVER: readonly string[] = ["migros"];

const APPROVED = new Set([
  "spends",
  "sends",
  "acts_physically",
  "deletes_for_good",
]);
const WRITES = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const isCallTo = (node: Node, name: string) => callOf(node)?.callee === name;

const isJson = (node: Node) => isCallTo(node, "json");

/** Whether a node holds a call to `approvedJson`. */
const buildsApproval = (node: Node | null | undefined) =>
  node !== null &&
  node !== undefined &&
  nodesWithin(node).some((n) => isCallTo(n, "approvedJson"));

/** The property `key` of an object literal, when it has one written plainly. */
const propertyOf = (node: Node | undefined, key: string) =>
  node?.type === "ObjectExpression"
    ? node.properties.find(
        (p) =>
          p.type === "ObjectProperty" && !p.computed && nameOf(p.key) === key
      )
    : undefined;

/**
 * Why a json call in reach of a marked handler binds nothing to what the person approved, or
 * nothing: a GET written as such, or given what approvedJson built, passes.
 */
const unbound = (call: Node, root: Node): string | undefined => {
  if (call.type !== "CallExpression") {
    return undefined;
  }
  const [arg] = call.arguments;
  if (arg?.type === "ObjectExpression") {
    const method = propertyOf(arg, "method");
    const literal =
      method?.type === "ObjectProperty" ? stringOf(method.value) : undefined;
    if (literal !== undefined && !WRITES.has(literal.toUpperCase())) {
      return undefined;
    }
    return literal === undefined
      ? "a json call whose method it cannot read"
      : `a ${literal} json call`;
  }
  // Given the intent approvedJson built: the call itself, or a name its result was bound to in
  // the same function (a const, or the parameter of a callback piped on it).
  if (buildsApproval(arg)) {
    return undefined;
  }
  if (
    arg?.type === "Identifier" &&
    nodesWithin(root).some(
      (n) => isCallTo(n, "approvedJson") && (n.start ?? 0) < (call.start ?? 0)
    )
  ) {
    return undefined;
  }
  return "a json call given something approvedJson did not build";
};

/** The rule for one worker's source files; web-sessions itself is the kit and is not held. */
export const jsonWriteProblems = (
  worker: string,
  functions: readonly ActsFor[],
  files: readonly SourceFile[],
  listed: readonly string[] = JSON_UNBOUND
): string[] => {
  const scopes = new Map(files.map((f) => [f.path, scopeOf(f)]));
  const onSite = [...scopes.values()].some((s) =>
    s.root.type === "Program"
      ? s.root.body.some(
          (st) =>
            st.type === "ImportDeclaration" &&
            st.source.value.startsWith("web-sessions/")
        )
      : false
  );
  if (worker === "web-sessions") {
    return [];
  }
  const everyCall = [...scopes.values()].flatMap((scope) =>
    nodesWithin(scope.root)
      .filter((n) => isCallTo(n, "json"))
      .flatMap((call) =>
        unbound(call, scope.root) === undefined ? [] : [call]
      )
  );
  if (listed.includes(worker)) {
    return onSite && everyCall.length > 0
      ? []
      : [
          `${worker} no longer makes json calls that bind nothing to what the person approved. Fix: take it off JSON_UNBOUND in scripts/web-json.ts`,
        ];
  }
  if (!onSite) {
    return [];
  }
  return files.flatMap((file) => {
    const scope = scopes.get(file.path);
    if (scope === undefined) {
      return [];
    }
    return handlersOf(file.text, file.path).flatMap((handler) => {
      const fn = functions.find((f) => f.name === handler.contract);
      // A deletion no agent can call asks nobody (`calledBy`), so it has no proof to bind.
      if (
        fn?.onBehalf === undefined ||
        !APPROVED.has(fn.onBehalf) ||
        fn.calledBy !== undefined
      ) {
        return [];
      }
      return reachedFrom(handler.node, scope, scopes, isJson).flatMap(
        ({ node: call, root, scope: at }) => {
          const why = unbound(call, root);
          return why === undefined
            ? []
            : [
                `${at.path}:${placeOf(call).line}: ${fn.id} writes to a site with ${why}, which binds nothing to what the person approved. Fix: approvedJson(<its approval>, …) and json(<what it built>), or a run with approvedWrite; a write that is the person's alone belongs in a function marked nobody_else`,
              ];
        }
      );
    });
  });
};
