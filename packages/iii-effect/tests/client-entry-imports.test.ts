// `iii-effect/client` needs nothing of Node, so a page can bundle it: every module it reaches
// through relative imports, followed to the end, imports no Node built-in (`node:` or bare).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import path from "node:path";

import { test } from "vitest";

/** Every module specifier a source imports or re-exports, types included. */
const SPECIFIER =
  /(?:^|\n)\s*(?:import|export)\b[^"'`;]*?\bfrom\s*["'](?<from>[^"']+)["']|(?:^|\n)\s*import\s*["'](?<bare>[^"']+)["']|\bimport\(\s*["'](?<dynamic>[^"']+)["']\s*\)/gu;

const specifiers = (source: string): readonly string[] =>
  [...source.matchAll(SPECIFIER)].flatMap((match) =>
    [match.groups?.from, match.groups?.bare, match.groups?.dynamic].filter(
      (found): found is string => found !== undefined
    )
  );

const BUILTINS = new Set(builtinModules);

const isNode = (specifier: string) =>
  specifier.startsWith("node:") || BUILTINS.has(specifier.split("/")[0] ?? "");

/** Each module reached from `entry` through relative imports, and what each imports. */
const reached = (entry: string) => {
  const seen = new Map<string, readonly string[]>();
  const queue = [entry];
  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || seen.has(file)) {
      continue;
    }
    const found = specifiers(readFileSync(file, "utf-8"));
    seen.set(file, found);
    for (const specifier of found) {
      if (specifier.startsWith(".")) {
        queue.push(path.resolve(path.dirname(file), specifier));
      }
    }
  }
  return seen;
};

const ENTRY = path.resolve(import.meta.dirname, "../src/client-entry.ts");

test("iii-effect/client reaches no Node built-in, however deep its relative imports go", () => {
  const modules = reached(ENTRY);
  // It does reach past the entry: the walk is not vacuous.
  assert.ok(modules.size > 5, `only ${modules.size} modules reached`);
  const offending = [...modules].flatMap(([file, found]) =>
    found
      .filter(isNode)
      .map(
        (specifier) =>
          `${path.relative(path.dirname(ENTRY), file)}: ${specifier}`
      )
  );
  assert.deepEqual(offending, []);
});

test("the walk sees a Node import where one is", () => {
  assert.deepEqual(
    specifiers(
      'import { readFile } from "node:fs/promises";\nimport path from "path";\nexport { x } from "./x.ts";\nimport "./side.ts";\nconst m = await import("crypto");'
    ).filter(isNode),
    ["node:fs/promises", "path", "crypto"]
  );
});
