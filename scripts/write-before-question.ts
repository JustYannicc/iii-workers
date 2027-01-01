// A function can start again after the person answers a service's question.
// Flag writes through another worker's contracts in the handler and its helpers
// so resuming a function does not repeat a change such as creating a file.
import type { ImportDeclaration, Node } from "@babel/types";

import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import { jsonFormat } from "../packages/iii-effect/src/json-format.ts";
import { reachedFrom, scopeOf } from "./reached.ts";
import type { SourceFile } from "./reached.ts";
import { handlersOf } from "./source-tree-defs.ts";
import { nameOf, nodesWithin, treeOf } from "./source-tree.ts";
import { isSpec } from "./worker-contracts.ts";
import type { Named } from "./worker-contracts.ts";

const CONTRACTS = /^[a-z][^:]*\/contracts$/u;

/** The writes each module of contracts exports: their ids, by their names in an import. */
export type Writes = ReadonlyMap<string, ReadonlyMap<string, string>>;

/** The writes among what a module exports. */
export const writesAmong = (
  exported: Iterable<readonly [string, unknown]>
): ReadonlyMap<string, string> =>
  new Map(
    [...exported].flatMap(([name, value]): [string, string][] =>
      isSpec(value) && value.readOnly !== true ? [[name, value.id]] : []
    )
  );

const isIdentifier = (node: Node): boolean => node.type === "Identifier";

const importsOf = ({ path, text }: SourceFile): ImportDeclaration[] =>
  treeOf(text, path).program.body.flatMap((statement) =>
    statement.type === "ImportDeclaration" &&
    statement.importKind !== "type" &&
    CONTRACTS.test(statement.source.value)
      ? [statement]
      : []
  );

/** The modules of other packages' contracts these sources import, to be loaded for the check. */
export const contractModules = (
  sources: readonly SourceFile[]
): readonly string[] => [
  ...new Set(
    sources.flatMap((file) => importsOf(file).map(({ source }) => source.value))
  ),
];

/** Whether a function can end with a service's question. */
const canAsk = ({ error }: AnySpec): boolean =>
  error !== undefined &&
  JSON.stringify(jsonFormat(error)).includes('"QuestionOpen"');

/** The other workers' writes a file imports, by the name it calls them. */
const importedWrites = (
  file: SourceFile,
  modules: Writes
): ReadonlyMap<string, readonly string[]> =>
  new Map(
    importsOf(file).flatMap(({ source, specifiers }) => {
      const exported = modules.get(source.value) ?? new Map<string, string>();
      return specifiers.map((each): [string, readonly string[]] => {
        if (each.type !== "ImportSpecifier") {
          return [each.local.name, [...exported.values()]];
        }
        const id = exported.get(nameOf(each.imported) ?? "");
        return [each.local.name, id === undefined ? [] : [id]];
      });
    })
  );

/** The rule for one worker, by its source files, its contracts and those of the workers it calls. */
export const writeBeforeQuestionProblems = (
  sources: readonly SourceFile[],
  named: readonly Named[],
  modules: Writes
): string[] => {
  const asking = new Set(
    named.flatMap(({ exported, spec }) => (canAsk(spec) ? [exported] : []))
  );
  if (asking.size === 0) {
    return [];
  }
  const scopes = new Map(sources.map((file) => [file.path, scopeOf(file)]));
  const writes = new Map(
    sources.map((file) => [file.path, importedWrites(file, modules)])
  );
  return sources.flatMap((file) => {
    const scope = scopes.get(file.path);
    if (scope === undefined) {
      return [];
    }
    return handlersOf(file.text, file.path).flatMap(({ contract, node }) => {
      if (!asking.has(contract)) {
        return [];
      }
      // The handler's node is this parse's own; what it reaches is in the scopes' trees.
      const here = nodesWithin(scope.root).find(
        (each) => each.start === node.start && each.end === node.end
      );
      const called = new Set(
        reachedFrom(here ?? node, scope, scopes, isIdentifier).flatMap(
          (each) =>
            writes.get(each.scope.path)?.get(nameOf(each.node) ?? "") ?? []
        )
      );
      return called.size === 0
        ? []
        : [
            `${file.path}: ${contract} can end with a service's question, and calls ${[...called].toSorted().join(", ")} of another worker: run again after the answer, it would do that twice. Fix: leave the function on the API (no QuestionOpen among its failures), or do both with one worker's tools, where connect/tools holds it to once`,
          ];
    });
  });
};
