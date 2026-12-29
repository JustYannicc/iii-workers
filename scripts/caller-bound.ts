// A function that acts on who calls it says so on its contract (`callerBound`), so approval-gate,
// which runs a held call itself after a person's yes, never holds one: it would see the gate in its
// caller's place. `pnpm check:worker` reads each handler `implement(<contract>, …)` in a worker's
// source and fails one that reads its caller while its contract says nothing.
//
// Reading the caller is, in the handler or in what it names that the worker defines (a const, a
// function, through imports of the worker's own files):
// - `callerConnection`, `callerIs`, `callerName` or `knownCaller` from iii-effect;
// - `.caller` or `.observer`, read or destructured, in a file that imports `CurrentInvocation` or
//   `Invocation` from iii-effect;
// - `_caller_worker_id`, the connection id the engine stamps on a payload, read or destructured;
// - a guard another worker exports: `fromHub`, `fromLayer`, `fromConnect`.
// Each import counts under another name (`callerIs as only`) and through a namespace
// (`iii.callerIs`) too.
//
// A contract that says the reading does not matter (`callerBound: { no: "why" }`) is listed in
// scripts/caller-bound-no.json with the same reason, so a new one is read by a person: whether the
// reason is true is nothing this can tell.
//
// What it does not see: a method of a service or of any object (`yield* callers.check()`), a
// function handed over as an argument, a helper handed the invocation in a file that does not
// import it, `implement` imported under another name or through a namespace, a re-export of any of
// the names above but a guard's from an entry GUARDS lists, a package's own function that reads the caller, and a name computed while the
// worker runs. A `call(…)` of the worker's own function is not followed on
// purpose: that function's caller is the worker itself.
import { readFileSync } from "node:fs";
import path from "node:path";

import type { Binding, NodePath } from "@babel/traverse";
import { Schema } from "effect";

import { isCallerBound } from "../packages/iii-effect/src/contract.ts";
import { children, keyName, memberKey } from "./request-path-ast.ts";
import {
  callsImported,
  fromIiiEffect,
  importSource,
  Unit,
} from "./swallowed-loops-unit.ts";
import type { SourceFile } from "./trace-payloads.ts";
import type { Named } from "./worker-contracts.ts";

/** What another worker exports to refuse every caller but one, by the entries that export it. */
export const GUARDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["fromConnect", ["connect/removal-costs", "connect/worker-steps"]],
  ["fromHub", ["messages/hub-only"]],
  ["fromLayer", ["smart-home/backend", "photos/layer-only"]],
]);

/** What iii-effect exports to tell who called. */
const TELLS = new Set([
  "callerConnection",
  "callerIs",
  "callerName",
  "knownCaller",
  "settledCaller",
]);

/** The connection id the engine writes into every object payload. */
const STAMP = "_caller_worker_id";

/** What of an invocation says who called: the worker, or the observer that delivered the call. */
const WHO = new Set(["caller", "observer"]);

/** What a source that reads its caller names somewhere, whatever it does with it. */
const NAMED = new RegExp(
  `\\b(?:${[...TELLS].join("|")}|(?:Current)?Invocation|${STAMP}|${[...GUARDS.keys()].join("|")})\\b`,
  "u"
);

/** The name a node reads off an object: `a.name`, `a?.name`, `a["name"]`, or `{ name } = a`. */
const readName = (at: NodePath): string | undefined => {
  const { node } = at;
  if (node.type === "MemberExpression") {
    return memberKey(at);
  }
  if (node.type === "OptionalMemberExpression") {
    return node.computed && node.property.type !== "StringLiteral"
      ? undefined
      : keyName(node.property);
  }
  return node.type === "ObjectProperty" && at.parent.type === "ObjectPattern"
    ? keyName(node.key)
    : undefined;
};

/** What an import binds: the name its module exports, `*` for a namespace, and the module. */
const importOf = (binding: Binding | undefined) => {
  const from = importSource(binding);
  const node = binding?.path.node;
  if (from === undefined) {
    return;
  }
  if (node?.type === "ImportNamespaceSpecifier") {
    return { from, name: "*" };
  }
  return node?.type === "ImportSpecifier"
    ? { from, name: keyName(node.imported) }
    : undefined;
};

/** The import a node names: by its local name, or as a member of a namespace import. */
const importedAt = (at: NodePath) => {
  const { node } = at;
  if (node.type === "Identifier") {
    return at.isReferencedIdentifier()
      ? importOf(at.scope.getBinding(node.name))
      : undefined;
  }
  if (node.type !== "MemberExpression" || node.object.type !== "Identifier") {
    return;
  }
  const module = importOf(at.scope.getBinding(node.object.name));
  return module?.name === "*"
    ? { from: module.from, name: memberKey(at) }
    : undefined;
};

const INVOCATION: ReadonlySet<string | undefined> = new Set([
  "*",
  "CurrentInvocation",
  "Invocation",
]);

/** Whether the file a node is in has iii-effect's invocation in its hands. */
const holdsInvocation = (at: NodePath) =>
  Object.values(at.scope.getProgramParent().bindings).some((binding) => {
    const imported = importOf(binding);
    return (
      imported !== undefined &&
      INVOCATION.has(imported.name) &&
      fromIiiEffect(imported.from)
    );
  });

/** What a node reads of its caller, as a person finds it in the source; undefined when nothing. */
const readsCaller = (at: NodePath): string | undefined => {
  const imported = importedAt(at);
  if (
    imported?.name !== undefined &&
    TELLS.has(imported.name) &&
    fromIiiEffect(imported.from)
  ) {
    return imported.name;
  }
  if (
    imported?.name !== undefined &&
    GUARDS.get(imported.name)?.includes(imported.from) === true
  ) {
    return imported.name;
  }
  const name = readName(at);
  if (name === STAMP) {
    return STAMP;
  }
  return name !== undefined && WHO.has(name) && holdsInvocation(at)
    ? `.${name} of the invocation`
    : undefined;
};

/** A handler that reads its caller: the contract as written, the name it is exported under, where. */
export interface Reader {
  readonly contract: string;
  readonly exported: string | undefined;
  readonly file: string;
  readonly line: number;
  readonly reads: string;
}

/** What a worker's source holds: the handlers that read their caller, the files that do not parse. */
export interface Found {
  readonly readers: readonly Reader[];
  readonly unparsed: readonly string[];
}

/** The name `contract` was exported under: what an import names, or a member of a namespace. */
const exportedName = (contract: NodePath): string | undefined => {
  const { node } = contract;
  if (node.type !== "Identifier") {
    return memberKey(contract);
  }
  const imported = contract.scope.getBinding(node.name)?.path.node;
  return imported?.type === "ImportSpecifier"
    ? keyName(imported.imported)
    : node.name;
};

/** Every handler of a worker's source that reads its caller, and the files that do not parse. */
export const callerReaders = (files: readonly SourceFile[]): Found => {
  // Most workers name none of it, and following a whole worker's names is slow.
  if (!files.some(({ text }) => NAMED.test(text))) {
    return { readers: [], unparsed: [] };
  }
  const unit = new Unit(files);
  const readers: Reader[] = [];
  for (const module of unit.modules.values()) {
    // A stand-in for tests serves another worker's contracts, and never on an engine in use.
    if (/^src\/testing(?:\.ts$|\/)/u.test(module.file)) {
      continue;
    }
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
        let reads: string | undefined;
        unit.walk(
          [handler],
          (inner) => {
            reads = readsCaller(inner);
            return reads !== undefined;
          },
          { intoCalls: false }
        );
        if (reads !== undefined) {
          readers.push({
            contract: contract.toString(),
            exported: exportedName(contract),
            file: module.file,
            line: at.node.loc?.start.line ?? 0,
            reads,
          });
        }
      },
    });
  }
  return { readers, unparsed: unit.unparsed };
};

const FIX =
  "Fix: callerBound: true on its contract when a call approval-gate runs in a client's place would be refused, answered as nobody's or kept under the gate's name; callerBound: { no: \"<why>\" } when the gate's call is as right as any other worker's, listed in scripts/caller-bound-no.json";

/** The handlers that read their caller while their contract does not say whether that binds it. */
export const callerBoundProblems = (
  files: readonly SourceFile[],
  contracts: readonly Named[]
): string[] => {
  const { readers, unparsed } = callerReaders(files);
  const byName = new Map(
    contracts.map(({ exported, spec }) => [exported, spec])
  );
  return [
    ...unparsed,
    ...readers.flatMap(({ contract, exported, file, line, reads }) => {
      const spec = byName.get(exported ?? "");
      if (spec === undefined) {
        return [
          `${file}:${line}: implement(${contract}, …) reads its caller (${reads}), and src/contracts.ts exports no contract ${exported ?? contract}, so nothing says whether that binds it. Fix: implement the contract by the name src/contracts.ts exports it under`,
        ];
      }
      // Nobody but its own worker calls an event, whatever it reads.
      return spec.private ||
        isCallerBound(spec) ||
        spec.callerBound !== undefined
        ? []
        : [
            `${spec.id} reads its caller (${reads}, implement(${contract}, …) at ${file}:${line}), and its contract does not say whether it acts on who calls it. ${FIX}`,
          ];
    }),
  ];
};

/** The contracts whose handler reads its caller though that does not matter, each with why. */
export const NO_FILE = "scripts/caller-bound-no.json";

const ListedNo = Schema.Struct({
  id: Schema.String,
  why: Schema.String.check(Schema.isNonEmpty()),
  worker: Schema.String,
});
const isListedNo = Schema.is(ListedNo);

/** The list, from the repository's root. Entries that are not well formed fail the check. */
export const readUnbound = (root: string): readonly unknown[] => {
  const parsed: unknown = JSON.parse(
    readFileSync(path.join(root, NO_FILE), "utf-8")
  );
  return Array.isArray(parsed) ? parsed : [parsed];
};

/** The reasons a worker's contracts give that the list does not have, and entries left over. */
export const unboundProblems = (
  worker: string,
  contracts: readonly Named[],
  listed: readonly unknown[]
): string[] => {
  const entries = listed
    .filter(isListedNo)
    .filter((each) => each.worker === worker);
  const said = contracts.flatMap(({ spec: { callerBound, id } }) =>
    callerBound === undefined || callerBound === true
      ? []
      : [{ id, why: callerBound.no }]
  );
  return [
    ...said.flatMap(({ id, why }) =>
      entries.some((entry) => entry.id === id && entry.why === why)
        ? []
        : [
            `${id} says callerBound: { no: … }, and ${NO_FILE} does not list it with that reason. Nothing checks that the reason is true, so a person reads the list. Fix: callerBound: true if it keeps or answers by its caller's name, else add { "worker": "${worker}", "id": "${id}", "why": "<the same reason>" }`,
          ]
    ),
    ...entries.flatMap((entry) =>
      said.some(({ id, why }) => id === entry.id && why === entry.why)
        ? []
        : [
            `${NO_FILE} lists ${entry.id} with a reason its contract does not give. Fix: take the entry off, or give both the same reason`,
          ]
    ),
  ];
};

/** Entries that are not well formed, or name a worker that is not there. */
export const malformedUnbound = (
  listed: readonly unknown[],
  workers: readonly string[]
): string[] =>
  listed.flatMap((each) =>
    isListedNo(each) && workers.includes(each.worker)
      ? []
      : [
          `${NO_FILE}: ${JSON.stringify(each)} needs the worker's name, the function's id and why`,
        ]
  );
