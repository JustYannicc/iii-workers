import assert from "node:assert/strict";

import { test } from "vitest";

import { changedDirs, FULL_RUN, fullBecause, importedDirs } from "./scope.ts";

const branch = {
  args: [],
  base: "abc123",
  branch: "feature",
  changed: ["workers/todoist/src/index.ts"],
  env: {},
};

test("a change inside one package on a branch may run partly", () => {
  assert.equal(fullBecause(branch), undefined);
});

test("--all, pnpm land, CI, main, no base and a change outside the packages each run everything", () => {
  assert.match(fullBecause({ ...branch, args: ["--all"] }) ?? "", /--all/u);
  assert.match(
    fullBecause({ ...branch, env: { [FULL_RUN]: "1" } }) ?? "",
    /pnpm land/u
  );
  assert.equal(fullBecause({ ...branch, env: { CI: "true" } }), "on CI");
  assert.equal(fullBecause({ ...branch, branch: "main" }), "on main");
  assert.match(
    fullBecause({ ...branch, base: undefined }) ?? "",
    /no merge base/u
  );
  for (const file of [
    "pnpm-lock.yaml",
    "scripts/affected.ts",
    "oxlint.config.ts",
    "workers/README.md",
  ]) {
    assert.match(
      fullBecause({ ...branch, changed: [...branch.changed, file] }) ?? "",
      /outside/u,
      file
    );
  }
});

test("changed files map to their package folders, each once", () => {
  assert.deepEqual(
    changedDirs([
      "workers/todoist/src/index.ts",
      "workers/todoist/tests/a.test.ts",
      "packages/iii-effect/src/contract.ts",
    ]),
    ["workers/todoist", "packages/iii-effect"]
  );
});

test("scripts/ depends on the packages it imports by relative path", () => {
  assert.deepEqual(
    importedDirs(
      [
        'import type { OnBehalf } from "../packages/iii-effect/src/contract.ts";',
        "import { pollId } from '../../packages/iii-effect-adapters/src/changes.ts';",
        'import { matchesGlob } from "../workers/agent-guard/src/globs.ts";',
        'import { pnpmPackages } from "./affected.ts";',
      ].join("\n")
    ),
    [
      "packages/iii-effect",
      "packages/iii-effect-adapters",
      "workers/agent-guard",
    ]
  );
});
