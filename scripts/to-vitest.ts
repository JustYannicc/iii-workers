// Move a package's tests from node:test to Vitest: every file of it that imports node:test
// (to-vitest-transform.ts says what changes in one), and its `test` script, which runs Vitest on
// the root's vitest.config.ts in the package's own folder. Safe to run again: a file already on
// Vitest and a script already running it are left as they are, so a branch that adds node:test
// files after the move runs it once more after its rebase.
//   node scripts/to-vitest.ts                every package whose tests already run on Vitest, and
//                                            the root's scripts/
//   node scripts/to-vitest.ts <folder>...    those packages too (`workers/x`, `packages/y`)
// What it cannot rewrite it prints, `<file>:<line>: <what>` each, leaves for a person, and then
// exits 1. Files it changed are formatted with oxfmt.
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { scriptsOf, testCommand } from "./test-runners.ts";
import { toVitest } from "./to-vitest-transform.ts";

const root = path.resolve(import.meta.dirname, "..");
const SKIP = new Set(["node_modules", "dist", ".git", ".iii"]);
const SOURCE = /\.(?:ts|tsx|mts)$/u;
// `node --test "tests/*.test.ts"`, with any `--import` before `--test` and any globs after.
const NODE_TEST = /node(?: --import \S+)* --test(?: "[^"]+")+/u;

/** The command a package's `test` script runs Vitest with, from its own folder. */
export const vitestCommand = (folder: string) =>
  `vitest run --config ${path.posix.join(path.posix.relative(folder, "."), "vitest.config.ts")}`;

const sources = (folder: string): string[] =>
  readdirSync(path.join(root, folder), { withFileTypes: true }).flatMap(
    (entry) => {
      const relative = path.posix.join(folder, entry.name);
      if (entry.isDirectory()) {
        // A folder with a package.json of its own is another package.
        return SKIP.has(entry.name) ||
          existsSync(path.join(root, relative, "package.json"))
          ? []
          : sources(relative);
      }
      return SOURCE.test(entry.name) ? [relative] : [];
    }
  );

const testScript = (folder: string): string | undefined =>
  scriptsOf(folder).test;

/** Every workspace package whose `test` script already runs Vitest. */
const onVitest = (): string[] =>
  [
    ".",
    ...["packages", "workers"].flatMap((group) =>
      readdirSync(path.join(root, group), { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => `${group}/${entry.name}`)
    ),
  ].filter((folder) => testCommand(folder).includes("vitest run"));

// The script's line in package.json, changed in place so the rest of the file keeps its layout.
const moveScript = (folder: string, left: string[]) => {
  const script = testScript(folder);
  // Already on Vitest, directly or through a script it runs (the root's `pnpm test:scripts`).
  if (script === undefined || testCommand(folder).includes("vitest run")) {
    return false;
  }
  if (!NODE_TEST.test(script)) {
    left.push(
      `${folder}/package.json: its test script does not run node --test as this script knows it`
    );
    return false;
  }
  const manifest = path.join(root, folder, "package.json");
  const text = readFileSync(manifest, "utf-8");
  const written = JSON.stringify(script).slice(1, -1);
  const moved = JSON.stringify(
    script.replace(NODE_TEST, vitestCommand(folder))
  ).slice(1, -1);
  writeFileSync(
    manifest,
    text.replace(`"test": "${written}"`, `"test": "${moved}"`)
  );
  return true;
};

const main = () => {
  const named = process.argv.slice(2).map((each) => each.replace(/\/$/u, ""));
  for (const folder of named) {
    if (!existsSync(path.join(root, folder, "package.json"))) {
      console.error(`${folder} has no package.json: name a package's folder`);
      process.exit(2);
    }
  }
  const folders = [...new Set([...onVitest(), ...named])].toSorted();
  const changed: string[] = [];
  const left: string[] = [];
  for (const folder of folders) {
    for (const file of sources(folder)) {
      const before = readFileSync(path.join(root, file), "utf-8");
      const { text, manual } = toVitest(before, file);
      left.push(...manual.map((line) => `${file}:${line}`));
      if (text !== before) {
        writeFileSync(path.join(root, file), text);
        changed.push(file);
      }
    }
    if (moveScript(folder, left)) {
      console.log(`${folder}: test runs ${vitestCommand(folder)}`);
    }
  }
  if (changed.length > 0) {
    execFileSync(path.join(root, "node_modules/.bin/oxfmt"), changed, {
      cwd: root,
      stdio: "inherit",
    });
  }
  console.log(
    `${changed.length} file${changed.length === 1 ? "" : "s"} moved to Vitest in ${folders.length} package${folders.length === 1 ? "" : "s"}.`
  );
  if (left.length > 0) {
    console.log(`\nLeft for a person:\n${left.join("\n")}`);
    process.exit(1);
  }
};

if (import.meta.main) {
  main();
}
