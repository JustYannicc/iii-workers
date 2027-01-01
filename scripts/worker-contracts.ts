// A worker's contracts as the checks read them: every `defineFunction` its src/contracts.ts
// exports, by the name it is exported under.
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { AnySpec, OnBehalf } from "../packages/iii-effect/src/contract.ts";
import { jsonFormat } from "../packages/iii-effect/src/json-format.ts";
import { codeOnly, escape } from "./code-text.ts";
import type { ActsFor } from "./on-behalf.ts";
import { isOwnId } from "./stock-workers.ts";
import { importsOf } from "./to-the-person.ts";
import { isRecord } from "./worker-shape.ts";

/** A contract as `defineFunction` returns it. */
export const isSpec = (value: unknown): value is AnySpec =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.description === "string" &&
  "input" in value &&
  "output" in value &&
  "json" in value;

/** Plumbing kept out of default listings: `internal: true` on the contract or its metadata. */
export const isInternal = (
  where: { readonly internal?: unknown } | undefined
): boolean => where?.internal === true;

export interface Named {
  /** The name `src/contracts.ts` exports it under. */
  readonly exported: string;
  readonly spec: AnySpec;
}

/**
 * Every contract `src/contracts.ts` of the worker in `dir` defines. Every one is the worker's:
 * other workers' contracts are imported where they are called, never re-exported there.
 */
export const namedContracts = async (dir: string): Promise<Named[]> => {
  const contracts: unknown = await import(
    pathToFileURL(path.join(dir, "src/contracts.ts")).href
  );
  // In export-name order, as Node lists a module's exports; a loader that hands back a plain
  // object (Vitest's) keeps them in the order they were written.
  return Object.entries(isRecord(contracts) ? contracts : {})
    .toSorted(([a], [b]) => (a < b ? -1 : Number(a > b)))
    .flatMap(([exported, value]) =>
      isSpec(value) ? [{ exported, spec: value }] : []
    );
};

/** A contract as the on-behalf rules read it. */
export const actsFor = ({ exported, spec }: Named): ActsFor => ({
  approvedBy: spec.approvedBy,
  byNameOnly: spec.byNameOnly !== undefined,
  calledBy: spec.calledBy,
  callers: spec.callers,
  describes: spec.approvalDescribe !== undefined,
  errors:
    spec.error === undefined ? "" : JSON.stringify(jsonFormat(spec.error)),
  id: spec.id,
  keeps: spec.keeps,
  name: exported,
  onBehalf: spec.onBehalf,
  readOnly: spec.readOnly === true,
  refuses: spec.refuses,
  // Only an event is exempt: `internal` and `visibility` hide a function, they let any caller in.
  event: spec.private,
});

/**
 * The ids `source` gives `defineFunction` (or `defineFunction<…>`), where it reads them: a string,
 * a template with nothing interpolated, or a constant the same file sets to one. An id built while
 * the worker runs (`${rule.id}`) is not seen.
 */
export const definedIds = (source: string): string[] => {
  const constants = new Map(
    [
      ...source.matchAll(
        /\bconst (?<name>[A-Z_][A-Z0-9_]*) = "(?<id>[^"]+)"/gu
      ),
    ].map(({ groups }) => [groups?.name ?? "", groups?.id ?? ""])
  );
  return source
    .split(/\bdefineFunction(?:<[^(]*>)?\(/u)
    .slice(1)
    .flatMap((call) => {
      const found =
        /\bid:\s*(?:"(?<literal>[^"]+)"|`(?<template>[^`$]+)`|(?<constant>[A-Z_][A-Z0-9_]*)\b)/u.exec(
          call
        );
      const id =
        found?.groups?.literal ??
        found?.groups?.template ??
        constants.get(found?.groups?.constant ?? "");
      return id === undefined ? [] : [id];
    });
};

/**
 * The worker's own functions its source defines outside what `src/contracts.ts` exports, so no
 * on-behalf rule would see them. `known` holds the exported ids and the hooks iii-effect builds.
 */
export const definedOutside = (
  files: readonly { readonly file: string; readonly source: string }[],
  worker: string,
  known: ReadonlySet<string>
): string[] =>
  files.flatMap(({ file, source }) =>
    definedIds(source).flatMap((id) =>
      isOwnId(worker, id) && !known.has(id)
        ? [
            `${id} is defined in ${file}, but src/contracts.ts does not export it, so the on-behalf rules never see it. Fix: export its contract from src/contracts.ts`,
          ]
        : []
    )
  );

/**
 * The contracts the module `from` exports, by export name, imported as `file` would import it;
 * none when it does not load.
 */
const contractsOf = async (
  file: string,
  from: string
): Promise<[string, AnySpec][]> => {
  let module: unknown;
  try {
    module = await import(
      pathToFileURL(createRequire(file).resolve(from)).href
    );
  } catch {
    return [];
  }
  return Object.entries(isRecord(module) ? module : {}).flatMap(
    ([name, value]): [string, AnySpec][] =>
      isSpec(value) ? [[name, value]] : []
  );
};

/**
 * The marks of the contracts `files` pass to `call(`, by the name each file calls them under:
 * `notesSend` for `import { send as notesSend } from "messages/contracts"`, `notes.send` for
 * `import * as notes from …`. Read from the imported module itself, never from an id in the source.
 * A name two files bind to contracts of different marks has none.
 */
export const calleeMarks = async (
  files: readonly { readonly file: string; readonly source: string }[]
): Promise<Map<string, OnBehalf | undefined>> => {
  const found = await Promise.all(
    files.flatMap(({ file, source }) => {
      const code = codeOnly(source);
      return importsOf(source)
        .filter(({ local }) =>
          new RegExp(`\\bcall\\(\\s*${escape(local)}\\b`, "u").test(code)
        )
        .map(async ({ from, imported, local }) => {
          const contracts = await contractsOf(file, from);
          return contracts.flatMap(
            ([name, spec]): [string, OnBehalf | undefined][] => {
              if (imported === "*") {
                return [[`${local}.${name}`, spec.onBehalf]];
              }
              return name === imported ? [[local, spec.onBehalf]] : [];
            }
          );
        });
    })
  );
  const marks = new Map<string, OnBehalf | undefined>();
  for (const [name, mark] of found.flat()) {
    marks.set(
      name,
      marks.has(name) && marks.get(name) !== mark ? undefined : mark
    );
  }
  return marks;
};
