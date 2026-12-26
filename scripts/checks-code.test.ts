// Which files are the checks' own code, and which changes touch it.
import assert from "node:assert/strict";
import path from "node:path";

import { afterAll, test } from "vitest";

import { checksCodeAt, checksCodeChanged } from "./checks-code.ts";
import type { JsonObject } from "./checks-tree.ts";
import { Link, repo } from "./gate-fixtures.ts";
import type { Change } from "./gate-fixtures.ts";
import { git } from "./git-objects.ts";
import { importsOf } from "./source-tree.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

const manifest = (
  scripts: Readonly<Record<string, string>> = {},
  more: JsonObject = {}
) =>
  JSON.stringify({
    dependencies: { shared: "workspace:*" },
    devDependencies: { effect: "1.0.0", vitest: "1.0.0" },
    name: "root",
    ...more,
    scripts: {
      "check:public": "node scripts/check-public.ts",
      counts: "node ./scripts/lint-counts.ts",
      "lint:counts": "pnpm counts",
      other: "node scripts/other.ts",
      ...scripts,
    },
  });

/** A lockfile where the root has these packages, and one worker its own. */
const lock = (versions: Readonly<Record<string, string>>, worker = "1.0.0") =>
  JSON.stringify({
    importers: {
      ".": {
        devDependencies: Object.fromEntries(
          Object.entries(versions).map(([name, version]) => [name, { version }])
        ),
      },
      "workers/one": { dependencies: { effect: { version: worker } } },
    },
    packages: {
      "effect@1.0.0": { resolution: { integrity: "aa" } },
      [`effect@${worker}`]: { resolution: { integrity: "aa" } },
    },
  });
const LOCKED = { effect: "1.0.0(vitest@1.0.0)", vitest: "1.0.0" };

const at = repo();
afterAll(() => {
  at.remove();
});
const main = at.commit({
  "lint-counts.json": "{}\n",
  "package.json": manifest(),
  "pnpm-lock.yaml": lock(LOCKED),
  "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
  "packages/shared/package.json": JSON.stringify({
    exports: { "./part": { import: "./src/part.ts" } },
    name: "shared",
  }),
  "packages/shared/src/part.ts": "export const part = 1;\n",
  "packages/shared/src/unused.ts": "export const unused = 1;\n",
  "scripts/check-public.ts":
    'import path from "node:path";\nimport type { A } from "./a.ts";\nconst later = await import("./later.ts");\n',
  "scripts/a.ts": 'export { deep } from "./deep.ts";\n',
  "scripts/deep.ts": 'import "effect";\nexport const deep = 1;\n',
  "scripts/later.ts": "export const later = 1;\n",
  "scripts/lint-counts.ts":
    'import { part } from "shared/part";\nimport rules from "./rules.json" with { type: "json" };\n',
  "scripts/other.ts": "export const other = 1;\n",
  "scripts/rules.json": "{}\n",
  "workers/one/package.json": '{"name":"one"}\n',
});
let branches = 0;
/** A branch from `from` with one commit more. */
const branch = (files: Readonly<Record<string, Change>>, from = main) => {
  branches += 1;
  at.git("switch", "--quiet", "-c", `branch-${branches}`, from);
  return at.commit(files);
};
/** What a branch from main that makes `files` changes of the checks' own code. */
const changed = (files: Readonly<Record<string, Change>>) =>
  checksCodeChanged(at.root, main, branch(files));
const none = { files: [], unread: undefined };
const only = (...files: string[]) => ({ files, unread: undefined });
const named = (file: string) => only(`${file} (a link, or in node_modules)`);

test("the files are what the two scripts import, directly or not, at once or later, from here or a package of the repository", () => {
  assert.deepEqual(
    checksCodeAt(at.root, main),
    only(
      "packages/shared/package.json",
      "packages/shared/src/part.ts",
      "pnpm-workspace.yaml",
      "scripts/a.ts",
      "scripts/check-public.ts",
      "scripts/deep.ts",
      "scripts/later.ts",
      "scripts/lint-counts.ts",
      "scripts/rules.json"
    )
  );
});

test("this repository's checks, the rule itself and what lands a change are covered, and lint-counts.json is not", () => {
  const { files, unread } = checksCodeAt(ROOT, "HEAD");
  assert.equal(unread, undefined);
  for (const file of [
    ".node-version",
    ".pnpmfile.mjs",
    "pnpm-workspace.yaml",
    "scripts/affected.ts",
    "scripts/by-hand-messages.ts",
    "scripts/check-public.ts",
    "scripts/checks-code.ts",
    "scripts/checks-settings.ts",
    "scripts/heavy-slot.ts",
    "scripts/land-decision.ts",
    "scripts/land.ts",
    "scripts/lander-decision.ts",
    "scripts/lander-io.ts",
    "scripts/lander-query.ts",
    "scripts/lander-queue.ts",
    "scripts/lander-rebase.ts",
    "scripts/lander-runs.ts",
    "scripts/lander-stack.ts",
    "scripts/lander.ts",
    "scripts/lint-counts.ts",
    "scripts/lint-since.ts",
    "scripts/public-patterns.ts",
    "scripts/public-sources.ts",
    "scripts/scope.ts",
    "scripts/source-tree.ts",
  ]) {
    assert.ok(files.includes(file), file);
  }
  assert.ok(!files.includes("lint-counts.json"));
  assert.ok(!files.includes("scripts/pinned-files.json"));
});

test("every file the lander and pnpm land import, directly or through another, is covered", () => {
  const covered = new Set(checksCodeAt(ROOT, "HEAD").files);
  const reached = new Set(["scripts/land.ts", "scripts/lander.ts"]);
  for (const file of reached) {
    const text = git(ROOT, ["show", `HEAD:${file}`]).toString();
    for (const each of importsOf(text, file)) {
      assert.ok(!each.dynamic, `${file} imports a path only known as it runs`);
      if (each.specifier.startsWith(".")) {
        reached.add(path.posix.join(path.posix.dirname(file), each.specifier));
      }
    }
  }
  assert.ok(reached.has("scripts/lander-stack.ts"));
  assert.deepEqual(
    [...reached].filter((file) => !covered.has(file)),
    []
  );
});

test("a file they run counts when it is changed, taken away, renamed or made a link", () => {
  assert.deepEqual(
    changed({ "scripts/deep.ts": "export const deep = 2;\n" }),
    only("scripts/deep.ts")
  );
  assert.deepEqual(
    changed({ "packages/shared/src/part.ts": "export const part = 2;\n" }),
    only("packages/shared/src/part.ts")
  );
  assert.deepEqual(changed({ "scripts/later.ts": null }).files, [
    "scripts/later.ts",
  ]);
  assert.deepEqual(
    changed({
      "scripts/a.ts": 'export { deep } from "./deeper.ts";\n',
      "scripts/deep.ts": null,
      "scripts/deeper.ts": 'import "effect";\nexport const deep = 1;\n',
    }),
    only("scripts/a.ts", "scripts/deep.ts", "scripts/deeper.ts")
  );
  assert.deepEqual(changed({ "scripts/deep.ts": new Link("other.ts") }).files, [
    "scripts/deep.ts",
  ]);
});

test("a file only the change's checks run counts, and so does one only the base's run by now", () => {
  assert.deepEqual(
    changed({
      "scripts/deep.ts": 'export * from "./new.ts";\n',
      "scripts/new.ts": "export const deep = 1;\n",
    }),
    only("scripts/deep.ts", "scripts/new.ts")
  );
  const later = branch({ "scripts/deep.ts": 'export * from "./other.ts";\n' });
  const other = branch({ "scripts/other.ts": "export const deep = 1;\n" });
  assert.deepEqual(checksCodeChanged(at.root, main, other), none);
  // What the base changed since then is not the branch's doing.
  assert.deepEqual(
    checksCodeChanged(at.root, later, other),
    only("scripts/other.ts")
  );
});

test("any other file is none of theirs, the counts and a private list's absence among them", () => {
  assert.deepEqual(
    changed({
      "lint-counts.json": '{"a":{}}\n',
      "packages/shared/src/unused.ts": "export const unused = 2;\n",
      "scripts/check-public.test.ts": "export {};\n",
      "scripts/other.ts": "export const other = 2;\n",
    }),
    none
  );
  assert.deepEqual(
    changed({ ".public-deny": "a word\n" }),
    only(".public-deny")
  );
});

test("of package.json's scripts only those that start or run the checks count", () => {
  const command = (scripts: Readonly<Record<string, string>>) =>
    changed({ "package.json": manifest(scripts) }).files;
  assert.deepEqual(command({ other: "node scripts/deep.ts" }), []);
  assert.deepEqual(command({ "check:public": "true" }), [
    "package.json (check:public)",
  ]);
  assert.deepEqual(command({ counts: "true" }), ["package.json (counts)"]);
  assert.deepEqual(command({ "prelint:counts": "true" }), [
    "package.json (prelint:counts)",
  ]);
  for (const name of ["check", "check:run", "precheck", "postcheck:run"]) {
    assert.deepEqual(command({ [name]: "true" }), [`package.json (${name})`]);
  }
  assert.deepEqual(command({ "check:worker": "true" }), []);
  // A command that runs another script makes that one the checks' own.
  assert.deepEqual(
    changed({
      "package.json": manifest({ counts: "node scripts/other.ts" }),
      "scripts/other.ts": "export const other = 2;\n",
    }).files,
    ["package.json (counts)", "scripts/other.ts"]
  );
});

const unread = (files: Readonly<Record<string, Change>>) =>
  changed(files).unread;

test("a side whose imports cannot be followed to the end is said to be unread", () => {
  assert.equal(
    unread({ "scripts/deep.ts": "export const = ;\n" }),
    "scripts/deep.ts:1 does not parse"
  );
  assert.equal(
    unread({ "scripts/deep.ts": 'import "./gone.ts";\n' }),
    "scripts/deep.ts imports a file that is not there"
  );
  assert.equal(
    unread({ "scripts/deep.ts": "\nawait import(process.argv[2]);\n" }),
    "scripts/deep.ts:2 imports a path only known as it runs"
  );
  assert.equal(
    unread({ "scripts/deep.ts": 'import "shared/unused";\n' }),
    "packages/shared/package.json does not export what scripts/deep.ts imports"
  );
});

test("a node_modules above what the checks run leaves the side unread, and one elsewhere does not", () => {
  const module = "node_modules/effect/index.js";
  assert.equal(
    unread({ [`scripts/${module}`]: "export {};\n" }),
    "scripts/node_modules is in the repository"
  );
  assert.equal(
    unread({ [`node_modules/one/${module}`]: "export {};\n" }),
    "node_modules is in the repository"
  );
  assert.equal(
    unread({ [module]: "export {};\n" }),
    "node_modules is in the repository"
  );
  assert.equal(
    unread({ "packages/shared/src/node_modules": new Link("../../other") }),
    "packages/shared/src/node_modules is in the repository"
  );
  assert.equal(unread({ [`workers/one/${module}`]: "" }), undefined);
});

test("a link and a path in a node_modules folder count wherever they are added or changed", () => {
  const link = "workers/one/docs";
  assert.deepEqual(changed({ [link]: new Link("../../docs") }), named(link));
  for (const file of [
    "workers/one/node_modules",
    "workers/one/node_modules/effect/index.js",
  ]) {
    assert.deepEqual(changed({ [file]: "" }), named(file));
  }
  const base = branch({ [link]: new Link("../../docs") });
  const since = (files: Readonly<Record<string, Change>>) =>
    checksCodeChanged(at.root, base, branch(files, base));
  assert.deepEqual(since({ "workers/one/a.ts": "\n" }), none);
  assert.deepEqual(since({ [link]: null }), none);
  assert.deepEqual(since({ [link]: new Link("../a.ts") }), named(link));
});

test("a worker's package.json that cannot be read matters only once the checks import it", () => {
  assert.deepEqual(changed({ "workers/one/package.json": "{" }), none);
  assert.equal(
    unread({
      "package.json": manifest({}, { dependencies: { one: "workspace:*" } }),
      "scripts/deep.ts": 'import "one";\n',
      "workers/one/package.json": "{",
    }),
    "scripts/deep.ts imports a package that is not found"
  );
});

test("a package.json in a folder above what the checks run counts, on either side", () => {
  const file = "scripts/package.json";
  assert.deepEqual(changed({ [file]: '{"name":"effect"}' }).files, [file]);
  const has = branch({ [file]: "{}" });
  assert.deepEqual(
    checksCodeChanged(at.root, has, branch({ [file]: null }, has)),
    only(file)
  );
  // An import finds the package it is in before any other.
  assert.deepEqual(
    changed({
      [file]: '{"name":"effect","exports":{".":"./other.ts"}}',
    }),
    only("scripts/other.ts (newly covered)", file)
  );
  assert.deepEqual(changed({ "workers/one/package.json": "{}" }), none);
});

const parts = (more: JsonObject) =>
  changed({ "package.json": manifest({}, more) }).files;

test("the root's package.json counts by what decides how the checks load", () => {
  for (const field of [
    "dependenciesMeta",
    "devEngines",
    "engines",
    "exports",
    "imports",
    "main",
    "name",
    "packageManager",
    "pnpm",
    "resolutions",
    "type",
  ]) {
    assert.deepEqual(parts({ [field]: "x" }), [`package.json (${field})`]);
  }
  assert.deepEqual(parts({ devDependencies: { effect: "2.0.0" } }), [
    "package.json (effect)",
  ]);
  assert.deepEqual(parts({ optionalDependencies: { effect: "1.0.0" } }), [
    "package.json (effect)",
  ]);
  assert.deepEqual(
    parts({
      description: "x",
      devDependencies: { another: "1.0.0", effect: "1.0.0", vitest: "2.0.0" },
    }),
    []
  );
});

test("a package the checks import counts when the lockfile has it otherwise, and no other does", () => {
  assert.deepEqual(
    changed({ "pnpm-lock.yaml": lock({ ...LOCKED, effect: "link:x" }) }),
    only("pnpm-lock.yaml (effect)")
  );
  assert.deepEqual(
    changed({
      "pnpm-lock.yaml": lock(LOCKED).replace(
        '"integrity":"aa"',
        '"integrity":"bb"'
      ),
    }),
    only("pnpm-lock.yaml (effect)")
  );
  const aliases = Array.from(
    { length: 9 },
    (_, n) => `a${n + 1}: &a${n + 1} [${`*a${n},`.repeat(9)}]\n`
  );
  // One that does not parse, one JSON has no word for, and one too large once its aliases are filled in.
  for (const text of ["{", "a: .nan\n", `a0: &a0 [1]\n${aliases.join("")}`]) {
    assert.equal(
      unread({ "pnpm-lock.yaml": text }),
      "pnpm-lock.yaml cannot be read"
    );
  }
  // A worker's new dependency, with what the lockfile gains for it.
  assert.deepEqual(
    changed({
      "pnpm-lock.yaml": lock({ ...LOCKED, vitest: "2.0.0" }, "2.0.0"),
      "workers/one/package.json": '{"dependencies":{"effect":"2.0.0"}}\n',
    }),
    none
  );
});

const takes = (version: string) =>
  unread({
    "package.json": manifest({}, { devDependencies: { effect: version } }),
  });

test("a dependency on a path of the repository is followed by its own name only", () => {
  for (const version of [
    "link:packages/shared",
    "file:packages/shared",
    "portal:packages/shared",
    "workspace:shared@*",
    "workspace:./packages/shared",
    "./packages/shared",
  ]) {
    assert.equal(takes(version), "package.json takes a package from a path");
  }
  assert.equal(
    takes("workspace:^"),
    "scripts/deep.ts imports a package that is not found"
  );
  assert.equal(takes("npm:other@1.0.0"), undefined);
});

test("a setting that takes a package from a path leaves the side unread", () => {
  assert.equal(
    unread({
      "package.json": manifest(
        {},
        { pnpm: { overrides: { effect: "link:packages/shared" } } }
      ),
    }),
    "package.json takes a package from a path"
  );
  assert.equal(
    unread({
      "pnpm-workspace.yaml": "overrides:\n  effect: link:packages/shared\n",
    }),
    "pnpm-workspace.yaml takes a package from a path"
  );
});

test("any change to a settings file at the root counts, with what a .pnpmfile imports", () => {
  for (const file of [
    ".node-version",
    ".npmrc",
    ".pnpmfile.cjs",
    ".pnpmfile.mjs",
  ]) {
    assert.deepEqual(changed({ [file]: "\n" }), only(file));
  }
  assert.deepEqual(
    changed({ "pnpm-workspace.yaml": "packages: []\n" }),
    only("pnpm-workspace.yaml")
  );
  assert.deepEqual(
    changed({ ".pnpmfile.mjs": 'import "./scripts/other.ts";\n' }),
    only(".pnpmfile.mjs", "scripts/other.ts (newly covered)")
  );
  assert.deepEqual(changed({ "workers/one/.npmrc": "\n" }), none);
});

test("the code that lands a change or starts the checks counts", () => {
  const files = [
    "scripts/affected.ts",
    "scripts/heavy-slot.ts",
    "scripts/land-decision.ts",
    "scripts/land.ts",
    "scripts/lander-decision.ts",
    "scripts/lander-io.ts",
    "scripts/lander-query.ts",
    "scripts/lander-queue.ts",
    "scripts/lander-rebase.ts",
    "scripts/lander-runs.ts",
    "scripts/lander-stack.ts",
    "scripts/lander.ts",
    "scripts/scope.ts",
  ];
  assert.deepEqual(
    changed(Object.fromEntries(files.map((file) => [file, "\n"]))),
    only(...files)
  );
});

test("a file the checks run from now on is named though it is as it was, unless main has them run it", () => {
  const runs = { "scripts/deep.ts": 'export * from "./other.ts";\n' };
  assert.deepEqual(
    changed(runs),
    only("scripts/deep.ts", "scripts/other.ts (newly covered)")
  );
  const base = branch(runs);
  const stops = branch({ "scripts/deep.ts": "export {};\n" }, base);
  const older = branch({ "workers/one/a.ts": "\n" }, base);
  assert.deepEqual(checksCodeChanged(at.root, stops, older), none);
});

test("a branch with no commit of its base says so", () => {
  at.git("switch", "--quiet", "--orphan", "apart");
  assert.deepEqual(checksCodeChanged(at.root, main, at.commit({ a: "a" })), {
    files: [],
    unread: "no commit in common with its base",
  });
});

test("an import that names no file of the repository and no package leaves its side unread", () => {
  for (const specifier of ["#deep", "file:///deep.ts", "/deep.ts"]) {
    assert.equal(
      unread({ "scripts/deep.ts": `import "${specifier}";\n` }),
      "scripts/deep.ts imports what cannot be followed"
    );
  }
});

test("a package.json that cannot be read, or a base like that, leaves every change unread", () => {
  assert.equal(unread({ "package.json": "{" }), "package.json cannot be read");
  const broken = branch({ "scripts/deep.ts": "export const = ;\n" });
  const unrelated = branch({ "scripts/other.ts": "\n" }, broken);
  assert.deepEqual(checksCodeChanged(at.root, broken, unrelated), {
    files: [],
    unread: "scripts/deep.ts:1 does not parse",
  });
});
