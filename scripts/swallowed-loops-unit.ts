// A worker's or package's `src/`, parsed once with source-tree.ts's parser and read with
// @babel/traverse's scopes, for swallowed-loops-scan.ts: what a name is bound to (a const, a
// function, an import of another of its files, a member of a namespace import), and a walk over
// what some code runs, following those names and `call(<a contract of its own>, …)` to the handler
// `implement` gives that contract. A function outside the unit, a method of an object and a
// parameter are not followed.
import path from "node:path";

import type { Binding, NodePath } from "@babel/traverse";
import type { Node } from "@babel/types";

import { child, children, programOf } from "./request-path-ast.ts";
import { parseFile, UnparsedError } from "./source-tree.ts";
import type { SourceFile } from "./trace-payloads.ts";

export interface Module {
  readonly file: string;
  readonly program: NodePath;
  readonly lines: readonly string[];
}

/** Whether an import's module is iii-effect's (or, inside a package, one of its own files). */
export const fromIiiEffect = (source: string) =>
  /^iii-effect(?:\/|$)/u.test(source) || source.startsWith(".");

/** The module an imported name comes from, when the binding is an import. */
export const importSource = (
  binding: Binding | undefined
): string | undefined => {
  const declaration = binding?.path.parent;
  return binding?.kind === "module" && declaration?.type === "ImportDeclaration"
    ? declaration.source.value
    : undefined;
};

/** Whether a call calls a function a given module exports by that name. */
export const callsImported = (
  at: NodePath,
  name: string,
  from: (source: string) => boolean
): boolean => {
  const { node } = at;
  if (
    node.type !== "CallExpression" ||
    node.callee.type !== "Identifier" ||
    node.callee.name !== name
  ) {
    return false;
  }
  const source = importSource(at.scope.getBinding(name));
  return source !== undefined && from(source);
};

export class Unit {
  readonly modules = new Map<string, Module>();
  readonly unparsed: string[] = [];
  private readonly fileOf = new Map<Node, string>();
  /** A contract's definition → the handlers `implement` gives it. */
  private readonly handlers = new Map<Node, NodePath[]>();

  constructor(files: readonly SourceFile[]) {
    for (const source of files) {
      const tree = parseFile(source.path, source.text);
      if (tree instanceof UnparsedError) {
        this.unparsed.push(tree.message);
        continue;
      }
      const program = programOf(tree);
      this.fileOf.set(program.node, source.path);
      this.modules.set(source.path, {
        file: source.path,
        lines: source.text.split("\n"),
        program,
      });
    }
    for (const module of this.modules.values()) {
      module.program.traverse({
        CallExpression: (at) => {
          const [contract, handler] = children(at, "arguments");
          if (
            !callsImported(at, "implement", fromIiiEffect) ||
            contract === undefined ||
            handler === undefined
          ) {
            return;
          }
          const defined = this.definitionOf(contract);
          if (defined !== undefined) {
            this.handlers.set(defined.node, [
              ...(this.handlers.get(defined.node) ?? []),
              handler,
            ]);
          }
        },
      });
    }
  }

  /** The file of the unit a node is in. */
  moduleOf(at: NodePath): Module | undefined {
    const program = at.findParent((each) => each.isProgram());
    const file = program === null ? undefined : this.fileOf.get(program.node);
    return file === undefined ? undefined : this.modules.get(file);
  }

  /** The unit's file an import of a relative module names. */
  private importedFile(from: string, source: string): string | undefined {
    if (!source.startsWith(".")) {
      return undefined;
    }
    const target = path.posix.normalize(
      path.posix.join(path.posix.dirname(from), source)
    );
    return this.modules.has(target) ? target : undefined;
  }

  /** What a binding of the unit is bound to: a function, a const's value; through imports of its files. */
  private bound(binding: Binding, depth = 0): NodePath | undefined {
    const declared = binding.path;
    if (binding.kind === "module") {
      const module = this.moduleOf(declared);
      const source = importSource(binding);
      const file =
        module === undefined || source === undefined
          ? undefined
          : this.importedFile(module.file, source);
      const { node } = declared;
      if (file === undefined || node.type !== "ImportSpecifier" || depth > 8) {
        return undefined;
      }
      const name =
        node.imported.type === "Identifier"
          ? node.imported.name
          : node.imported.value;
      const exported = this.modules.get(file)?.program.scope.getBinding(name);
      return exported === undefined
        ? undefined
        : this.bound(exported, depth + 1);
    }
    if (declared.node.type === "FunctionDeclaration") {
      return declared;
    }
    if (
      declared.node.type === "VariableDeclarator" &&
      declared.node.id.type === "Identifier"
    ) {
      return child(declared, "init");
    }
    return undefined;
  }

  /** What a name, or a member of a namespace import of the unit's file (`c.look`), is bound to. */
  definitionOf(at: NodePath): NodePath | undefined {
    const { node } = at;
    if (node.type === "Identifier") {
      const binding = at.scope.getBinding(node.name);
      return binding === undefined ? undefined : this.bound(binding);
    }
    if (
      node.type !== "MemberExpression" ||
      node.computed ||
      node.object.type !== "Identifier" ||
      node.property.type !== "Identifier"
    ) {
      return undefined;
    }
    const binding = at.scope.getBinding(node.object.name);
    const module = this.moduleOf(at);
    const source = importSource(binding);
    if (
      binding?.path.node.type !== "ImportNamespaceSpecifier" ||
      module === undefined ||
      source === undefined
    ) {
      return undefined;
    }
    const file = this.importedFile(module.file, source);
    const exported =
      file === undefined
        ? undefined
        : this.modules.get(file)?.program.scope.getBinding(node.property.name);
    return exported === undefined ? undefined : this.bound(exported);
  }

  /**
   * Walks each node the roots run, following the unit's names and `call`s of its own contracts,
   * each place once; `visit` returning true stops the walk. With `intoCalls: false`, a `call` of
   * its own contract is not followed into that contract's handler.
   */
  walk(
    roots: readonly NodePath[],
    visit: (at: NodePath) => boolean,
    { intoCalls = true }: { readonly intoCalls?: boolean } = {}
  ): boolean {
    const seen = new Set<Node>();
    const queue = [...roots];
    const state = { stopped: false };
    const enter = (at: NodePath) => {
      if (state.stopped || visit(at)) {
        state.stopped = true;
        return;
      }
      queue.push(...this.next(at, intoCalls));
    };
    const visitor = {
      enter: (inner: NodePath) => {
        if (state.stopped) {
          inner.stop();
          return;
        }
        enter(inner);
      },
    };
    for (
      let at = queue.shift();
      at !== undefined && !state.stopped;
      at = queue.shift()
    ) {
      if (!seen.has(at.node)) {
        seen.add(at.node);
        enter(at);
        at.traverse(visitor);
      }
    }
    return state.stopped;
  }

  /** What running a node runs besides what it holds: what a name is bound to, a called contract's handlers. */
  private next(at: NodePath, intoCalls: boolean): NodePath[] {
    const { node } = at;
    if (node.type === "Identifier" && at.isReferencedIdentifier()) {
      const defined = this.definitionOf(at);
      return defined === undefined ? [] : [defined];
    }
    if (!intoCalls || !callsImported(at, "call", fromIiiEffect)) {
      return [];
    }
    const [contract] = children(at, "arguments");
    const defined =
      contract === undefined ? undefined : this.definitionOf(contract);
    return defined === undefined ? [] : (this.handlers.get(defined.node) ?? []);
  }

  /** Whether running the expressions reaches an iii `call(…)`. */
  reachesCall(roots: readonly NodePath[]): boolean {
    return this.walk(roots, (at) => callsImported(at, "call", fromIiiEffect));
  }
}
