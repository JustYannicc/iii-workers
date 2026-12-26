// What a function of a worker reaches through the worker's own functions: in its file, and through a
// relative import, by name. A call behind a service it yields (a Context) is not followed, nor is a
// name built while the worker runs.
import path from "node:path";

import type { Node } from "@babel/types";

import { nameOf, nodesWithin, treeOf } from "./source-tree.ts";

export interface SourceFile {
  readonly path: string;
  readonly text: string;
}

/** A file's top-level names (functions and consts) and what it imports, by local name. */
export interface Scope {
  readonly path: string;
  readonly root: Node;
  readonly bindings: ReadonlyMap<string, Node>;
  readonly imports: ReadonlyMap<string, { file: string; name: string }>;
}

export const scopeOf = ({ path: file, text }: SourceFile): Scope => {
  const tree = treeOf(text, file);
  const bindings = new Map<string, Node>();
  const imports = new Map<string, { file: string; name: string }>();
  for (const statement of tree.program.body) {
    if (statement.type === "ImportDeclaration") {
      const spec = statement.source.value;
      if (spec.startsWith(".")) {
        const target = path.posix.normalize(
          path.posix.join(path.posix.dirname(file), spec)
        );
        for (const s of statement.specifiers) {
          imports.set(s.local.name, {
            file: target,
            name:
              s.type === "ImportSpecifier" ? (nameOf(s.imported) ?? "") : "",
          });
        }
      }
      continue;
    }
    const declared =
      "declaration" in statement && statement.declaration
        ? statement.declaration
        : statement;
    if (declared.type === "VariableDeclaration") {
      for (const { id, init } of declared.declarations) {
        if (id.type === "Identifier" && init) {
          bindings.set(id.name, init);
        }
      }
    } else if (
      declared.type === "FunctionDeclaration" &&
      declared.id !== null &&
      declared.id !== undefined
    ) {
      bindings.set(declared.id.name, declared);
    }
  }
  return { bindings, imports, path: file, root: tree.program };
};

/** Something reached, with the function it sits in and that function's file. */
export interface Reached {
  readonly node: Node;
  readonly root: Node;
  readonly scope: Scope;
}

/** Every node that is `wanted`, in `start` or in any of the worker's own functions it reaches. */
export const reachedFrom = (
  start: Node,
  scope: Scope,
  scopes: ReadonlyMap<string, Scope>,
  wanted: (node: Node) => boolean
): readonly Reached[] => {
  const seen = new Set<Node>([start]);
  const queue: { node: Node; scope: Scope }[] = [{ node: start, scope }];
  const found: Reached[] = [];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const node of nodesWithin(next.node)) {
      if (wanted(node)) {
        found.push({ node, root: next.node, scope: next.scope });
      }
      if (node.type !== "Identifier") {
        continue;
      }
      const own = next.scope.bindings.get(node.name);
      const imported = next.scope.imports.get(node.name);
      const there =
        imported === undefined ? undefined : scopes.get(imported.file);
      const target = own ?? there?.bindings.get(imported?.name ?? "");
      const targetScope = own === undefined ? there : next.scope;
      if (
        target !== undefined &&
        targetScope !== undefined &&
        !seen.has(target)
      ) {
        seen.add(target);
        queue.push({ node: target, scope: targetScope });
      }
    }
  }
  return found;
};
