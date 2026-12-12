// A worker's contracts as the checks read them: every `defineFunction` its src/contracts.ts
// exports, by the name it is exported under.
import path from "node:path";
import { pathToFileURL } from "node:url";

import { jsonFormat } from "../packages/iii-effect/src/contract.ts";
import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import type { ActsFor } from "./on-behalf.ts";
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
  return Object.entries(isRecord(contracts) ? contracts : {}).flatMap(
    ([exported, value]) => (isSpec(value) ? [{ exported, spec: value }] : [])
  );
};

/** A contract as the on-behalf rules read it. */
export const actsFor = ({ exported, spec }: Named): ActsFor => ({
  describes: spec.approvalDescribe !== undefined,
  errors:
    spec.error === undefined ? "" : JSON.stringify(jsonFormat(spec.error)),
  id: spec.id,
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
      id.startsWith(`${worker}::`) && !known.has(id)
        ? [
            `${id} is defined in ${file}, but src/contracts.ts does not export it, so the on-behalf rules never see it. Fix: export its contract from src/contracts.ts`,
          ]
        : []
    )
  );
