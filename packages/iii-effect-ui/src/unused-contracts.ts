// The build's part of a page whose worker has many functions: an esbuild plugin for ui/build.mjs that
// leaves out of the page the contracts it never calls. esbuild keeps every const that a call makes,
// used or not, since the call could do something; a contract only describes a function. So at build
// time each such const of a contracts file is made by a call esbuild may drop with it. What the page
// uses is made as before, in the same order, but for its descriptions: those are for the engine and
// for agents, who read them from the worker, and no page shows one.
import { readFile } from "node:fs/promises";

import { parse } from "@babel/parser";
import * as Predicate from "effect/Predicate";
import type { Plugin } from "esbuild";

/** A worker's own contracts, and the parts it splits them into: src/contracts.ts, src/service-contract.ts. */
// oxlint-disable-next-line require-unicode-regexp -- esbuild hands a filter to Go, which knows no such flag.
const CONTRACTS = /[\\/]src[\\/][^\\/]*contracts?\.ts$/;

/** A contracts file in which every const made by a call can be dropped where nothing uses it. */
export const droppable = (text: string): string => {
  const { body } = parse(text, {
    plugins: ["typescript"],
    sourceType: "module",
  }).program;
  const calls = body.flatMap((statement) => {
    const declared =
      statement.type === "ExportNamedDeclaration"
        ? statement.declaration
        : statement;
    return declared?.type === "VariableDeclaration" && declared.kind === "const"
      ? declared.declarations.flatMap(({ init }) =>
          init?.type === "CallExpression" ? [init] : []
        )
      : [];
  });
  let rest = text;
  let made = "";
  for (const { end, start } of calls.toReversed()) {
    if (Predicate.isNumber(start) && Predicate.isNumber(end)) {
      made = `/* @__PURE__ */ (() => (${rest.slice(start, end)}))()${rest.slice(end)}${made}`;
      rest = rest.slice(0, start);
    }
  }
  return `${rest}${made}`;
};

/** A description written out in an object, up to what ends it there. */
const DESCRIPTION = /(?<=[{,]\s*)description:\s*"(?:[^"\\]|\\.)*"(?=\s*[,}])/gu;

/** A contracts file whose descriptions say nothing. */
export const undescribed = (text: string): string =>
  text.replaceAll(DESCRIPTION, 'description: ""');

/** For `plugins` of iii's `buildWorkerUi` or of console-blocks' `buildConsoleBlocksPage`. */
export const unusedContracts = (): Plugin => ({
  name: "unused-contracts",
  setup: (build) => {
    build.onLoad({ filter: CONTRACTS }, async ({ path }) => ({
      contents: droppable(undescribed(await readFile(path, "utf-8"))),
      loader: "ts",
    }));
  },
});
