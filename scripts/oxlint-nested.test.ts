// lint:counts and `pnpm check` run oxlint with nested configs off, so a `.oxlintrc.json` in a folder
// cannot turn a rule off there. This runs the oxlint the repository pins, on a throwaway folder
// whose root config oxlint finds on its own, as it finds the repository's, while the file loads.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, test } from "vitest";

import { OXLINT_FLAGS } from "./lint-counts-core.ts";

const folder = mkdtempSync(path.join(tmpdir(), "oxlint-nested-"));
afterAll(() => {
  rmSync(folder, { force: true, recursive: true });
});
writeFileSync(
  path.join(folder, ".oxlintrc.json"),
  '{ "rules": { "no-debugger": "error" } }\n'
);
mkdirSync(path.join(folder, "inner"));
writeFileSync(
  path.join(folder, "inner/.oxlintrc.json"),
  '{ "rules": { "no-debugger": "off" } }\n'
);
writeFileSync(path.join(folder, "inner/x.js"), "debugger;\n");
// oxlint's default ignore file, read from the folder it runs in.
writeFileSync(path.join(folder, ".eslintignore"), "inner/hidden.js\n");
writeFileSync(path.join(folder, "inner/hidden.js"), "debugger;\n");

const oxlint = path.resolve(import.meta.dirname, "../node_modules/.bin/oxlint");
const lint = (flags: readonly string[], target = "inner/x.js") =>
  spawnSync(oxlint, [...flags, "--format", "json", target], {
    cwd: folder,
    encoding: "utf-8",
  }).stdout;
const withNested = lint([]);
const withFlags = lint(OXLINT_FLAGS);

test("finding 3: with lint:counts' flags a nested config turns nothing off", () => {
  // Without them, the nested config wins: what the flags are for.
  assert.doesNotMatch(withNested, /no-debugger/u);
  assert.match(withFlags, /no-debugger/u);
});

const hiddenBare = lint([], "inner/hidden.js");
const hiddenFlagged = lint(OXLINT_FLAGS, "inner/hidden.js");

test("should-fix 2: with lint:counts' flags a root .eslintignore hides nothing", () => {
  // Without them, oxlint skips what .eslintignore names: what the empty ignore path is for.
  assert.doesNotMatch(hiddenBare, /no-debugger/u);
  assert.match(hiddenFlagged, /no-debugger/u);
});
