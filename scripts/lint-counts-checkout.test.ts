// `lint:counts --since <ref> --checkout <folder>`: this checkout's scripts, dependencies and lint
// rules judge the commit checked out in another folder, which is only read.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";

import { afterAll, test } from "vitest";

import { repo } from "./gate-fixtures.ts";
import type { Change, Repo } from "./gate-fixtures.ts";

const ROOT = path.resolve(import.meta.dirname, "..");

// Imports resolve in this checkout: the throwaway repositories have no node_modules.
const config = (allow: number, before = "") => `${before}
import landminesPlugin from "@interfere/landmines";
const landmines = {
  "landmines/no-fixed-sleep": ["error", { allow: { "a.test.ts": ${allow} } }],
};
export default {
  jsPlugins: [{ name: "landmines", specifier: "@interfere/landmines" }],
  rules: landminesPlugin === undefined ? {} : landmines,
};
`;
const counts = (count: number) =>
  `${JSON.stringify({ "anti-slop/no-runtime-typeof": { "a.ts": count } })}\n`;

const manifest = (scripts: Readonly<Record<string, string>> = {}) =>
  JSON.stringify({
    scripts: { "lint:counts": "node scripts/lint-counts.ts", ...scripts },
  });

const made: Repo[] = [];
afterAll(() => {
  for (const each of made) {
    each.remove();
  }
});

/** A branch that makes `change` on a main with a config and counts, and what the check says of it. */
const judged = (change: Record<string, Change>, folder = ".") => {
  const at = repo("change");
  made.push(at);
  at.commit({
    "a.ts": "export const a = 1;\n",
    "lint-counts.json": counts(1),
    "oxlint.config.ts": config(2),
    "package.json": manifest(),
    "packages/one/b.ts": "export const b = 1;\n",
  });
  at.git("switch", "--quiet", "-c", "branch");
  at.commit(change);
  const run = (...more: string[]) => {
    // From another folder than either checkout: neither root depends on where it runs.
    const { status, stderr, stdout } = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "scripts/lint-counts.ts"),
        "--since",
        "main",
        "--checkout",
        path.join(at.root, folder),
        ...more,
      ],
      { cwd: path.dirname(at.root), encoding: "utf-8" }
    );
    return { output: `${stdout}${stderr}`, status };
  };
  return { byHand: run("--by-hand"), ordinary: run(), root: at.root };
};

const ordinaryChange = judged({ "a.ts": "export const a = 2;\n" });
const raised = judged({ "lint-counts.json": counts(2) }, "packages/one");
const disabled = judged({
  "a.test.ts":
    "// oxlint-disable-next-line landmines/no-fixed-sleep -- slow\nawait sleep(1000);\n",
});
const lowered = judged({ "oxlint.config.ts": config(1) });
// Written to the current folder when the config is loaded, whichever process loads it.
const LOADED = "loaded.txt";
const changedConfig = judged({
  "lint-counts.json": counts(2),
  "oxlint.config.ts": config(
    2,
    `import { writeFileSync } from "node:fs";\nwriteFileSync("${LOADED}", "");`
  ),
});
const changedCheck = judged({
  "package.json": manifest({ "lint:counts": "node scripts/counts.ts" }),
  "scripts/check-public.ts": "export {};\n",
});
const otherCommand = judged({ "package.json": manifest({ other: "true" }) });
const misused = [
  ["--checkout", "."],
  ["--since", "main", "--checkout"],
].map((args) =>
  spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts/lint-counts.ts"), ...args],
    { encoding: "utf-8" }
  )
);

test("an ordinary change passes in both modes", () => {
  assert.equal(
    ordinaryChange.ordinary.status,
    0,
    ordinaryChange.ordinary.output
  );
  assert.match(ordinaryChange.ordinary.output, /No lint count raised since/u);
  assert.equal(ordinaryChange.byHand.status, 0, ordinaryChange.byHand.output);
});

test("the other checkout's counts and comments are the ones judged, from any folder of it", () => {
  assert.equal(raised.ordinary.status, 1);
  assert.match(
    raised.ordinary.output,
    /^a\.ts: anti-slop\/no-runtime-typeof is counted 2 in lint-counts\.json here and 1 at the merge base/mu
  );
  assert.equal(raised.byHand.status, 0, raised.byHand.output);
  assert.equal(disabled.ordinary.status, 1);
  assert.match(
    disabled.ordinary.output,
    /^a\.test\.ts:1: a comment turns no-fixed-sleep off/mu
  );
});

test("a config whose allow counts were only lowered is resolved with this checkout's dependencies", () => {
  assert.equal(lowered.ordinary.status, 0, lowered.ordinary.output);
  assert.doesNotMatch(lowered.ordinary.output, /was not loaded/u);
  assert.equal(lowered.byHand.status, 0, lowered.byHand.output);
});

test("a config with any other change is reported and not loaded, and the counts are still compared", () => {
  assert.equal(changedConfig.byHand.status, 1);
  assert.match(
    changedConfig.byHand.output,
    /^oxlint\.config\.ts: its text changes outside lower numeric landmines allow counts\./mu
  );
  assert.equal(changedConfig.ordinary.status, 1);
  assert.match(changedConfig.ordinary.output, /it was not loaded/u);
  assert.match(changedConfig.ordinary.output, /^a\.ts: .* is counted 2/mu);
  for (const folder of [
    ROOT,
    changedConfig.root,
    path.dirname(changedConfig.root),
  ]) {
    assert.ok(!existsSync(path.join(folder, LOADED)), folder);
  }
});

test("a change to the checks' own code is reported by --by-hand alone, another command of package.json by neither", () => {
  assert.equal(changedCheck.byHand.status, 1);
  assert.match(
    changedCheck.byHand.output,
    /^package\.json \(lint:counts\), scripts\/check-public\.ts: the code of check:public and lint:counts, .*this pull request changes the checks' own code: send its number and head for an independent read; it is merged by hand \(AGENTS\.md\)\.\n\n1 finding needs an independent read\.$/mu
  );
  assert.equal(changedCheck.ordinary.status, 0, changedCheck.ordinary.output);
  assert.equal(otherCommand.byHand.status, 0, otherCommand.byHand.output);
  assert.equal(otherCommand.ordinary.status, 0, otherCommand.ordinary.output);
});

test("the other checkout gets no file of the check's own", () => {
  assert.deepEqual(readdirSync(ordinaryChange.root).toSorted(), [
    ".git",
    "a.ts",
    "lint-counts.json",
    "oxlint.config.ts",
    "package.json",
    "packages",
  ]);
});

test("--checkout goes with --since and names a folder", () => {
  for (const { status, stderr } of misused) {
    assert.equal(status, 1);
    assert.match(stderr, /^Usage: pnpm lint:counts --since <ref>/mu);
  }
});
