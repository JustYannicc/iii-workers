import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import path from "node:path";

import { beforeAll, test } from "vitest";

import manifest from "../package.json" with { type: "json" };

const exerciseScope = (cwd: string) => {
  // Exercise local selection even inside CI or a full run. Keep git in this fixture.
  const env = {
    GIT_CONFIG_GLOBAL: devNull,
    HOME: process.env.HOME,
    // A single package at a time can print even with the silent reporter.
    III_RUN_CORES: "4",
    PATH: process.env.PATH,
  };
  const git = (...args: string[]) => execFileSync("git", args, { cwd, env });
  const write = (file: string, text: string) => {
    writeFileSync(path.join(cwd, file), text);
  };
  mkdirSync(path.join(cwd, "scripts"));
  for (const file of [
    "scope.ts",
    "affected.ts",
    "test-weights.json",
    "lint-counts-core.ts",
    "run-cores.ts",
  ]) {
    copyFileSync(
      path.join(import.meta.dirname, file),
      path.join(cwd, "scripts", file)
    );
  }
  write(
    "package.json",
    JSON.stringify({ packageManager: manifest.packageManager, type: "module" })
  );
  write(".gitignore", "node_modules/\n");
  write(
    "pnpm-workspace.yaml",
    "offline: true\nlockfile: false\nreporter: silent\npackages: ['workers/*']\n"
  );
  for (const name of ["first", "second", "third"]) {
    const dir = `workers/${name}`;
    mkdirSync(path.join(cwd, dir), { recursive: true });
    write(
      `${dir}/package.json`,
      JSON.stringify({ name, scripts: { test: "node test.cjs" } })
    );
    write(`${dir}/test.cjs`, `console.log("ran ${name}");`);
  }
  git("init", "-q", "-b", "feature");
  git("add", ".");
  git(
    "-c",
    "user.name=test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "-qm",
    "base"
  );
  git("update-ref", "refs/remotes/origin/main", "HEAD");

  const run = () => {
    const result = spawnSync(process.execPath, ["scripts/scope.ts", "test"], {
      cwd,
      env,
      encoding: "utf-8",
    });
    return {
      output: `${result.stdout}\n${result.stderr}`,
      status: result.status,
    };
  };
  write("pnpm-lock.yaml", "# changed\n");
  const full = run();
  rmSync(path.join(cwd, "pnpm-lock.yaml"));
  const unchanged = run();
  write("workers/first/change.txt", "changed");
  write("workers/second/change.txt", "changed");
  const filtered = run();
  write(
    "workers/first/test.cjs",
    'console.error("failed first"); process.exit(7);'
  );
  return { full, unchanged, filtered, failed: run() };
};

let results: ReturnType<typeof exerciseScope>;
beforeAll(() => {
  const cwd = mkdtempSync(path.join(tmpdir(), "scope-"));
  try {
    results = exerciseScope(cwd);
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
});

test("a lockfile change shows output from every package", () => {
  const { output, status } = results.full;
  assert.equal(status, 0, output);
  assert.match(output, /ran first/u);
  assert.match(output, /ran second/u);
  assert.match(output, /ran third/u);
});

test("an unchanged branch runs no package tests", () => {
  const { output, status } = results.unchanged;
  assert.equal(status, 0, output);
  assert.doesNotMatch(output, /ran (?:first|second|third)/u);
});

test("a filtered run shows tests only for changed workers", () => {
  const { output, status } = results.filtered;
  assert.equal(status, 0, output);
  assert.match(output, /ran first/u);
  assert.match(output, /ran second/u);
  assert.doesNotMatch(output, /ran third/u);
});

test("a failed package prints its error and fails the scoped run", () => {
  const { output, status } = results.failed;
  assert.equal(status, 1, output);
  assert.match(output, /failed first/u);
});
