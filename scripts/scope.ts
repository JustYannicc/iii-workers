// What `pnpm check`, `pnpm typecheck` and `pnpm test` run on. On a branch, only what the change
// can affect against origin/main: the packages it touches, everything that depends on them, and
// scripts/ when it imports one of those. A change outside `workers/*/` and `packages/*/` selects
// everything (scripts/affected.ts selects less for a pull request on CI). Everything runs on `main`, on CI (`CI` set),
// inside pnpm land (III_FULL_RUN=1) and with `--all`. The change is what differs from the merge
// base with origin/main, committed or not, untracked files included.
//   node scripts/scope.ts check [--all]   ultracite check, then the lint counts, on the scope
//   node scripts/scope.ts test [--all]    the scope's package tests (`pnpm test` runs the tests
//                                         of scripts/ before it, always, as CI does: some read
//                                         every worker's files)
// scripts/typecheck.ts reads the same scope.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { pnpmPackages, touchesEverything } from "./affected.ts";
import type { Package } from "./affected.ts";
import { OXLINT_FLAGS } from "./lint-counts-core.ts";
import { runCores, testSplit, VITEST_WORKERS } from "./run-cores.ts";

const root = path.resolve(import.meta.dirname, "..");
export const ALL = "--all";
/** Set by pnpm land for its gates, so what it proves is the full run. */
export const FULL_RUN = "III_FULL_RUN";
const BASE_REF = "origin/main";
const PACKAGE_DIR = /^(?:workers|packages)\/[^/]+/u;
const IMPORTED_PACKAGE =
  /["'](?:\.\.\/)+(?<dir>(?:workers|packages)\/[^/"']+)\//gu;

export type Scope =
  | { readonly all: true; readonly why: string }
  | {
      readonly all: false;
      readonly base: string;
      readonly packages: readonly Package[];
      /** Whether scripts/ imports a selected package, so its type check and lint run too. */
      readonly root: boolean;
    };

/** Why this run is the full one, or undefined when it may be partial. */
export const fullBecause = (run: {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly branch: string | undefined;
  readonly base: string | undefined;
  readonly changed: readonly string[];
}): string | undefined => {
  if (run.args.includes(ALL)) {
    return `${ALL} was given`;
  }
  if (run.env[FULL_RUN] === "1") {
    return `${FULL_RUN}=1 (pnpm land)`;
  }
  if (run.env.CI !== undefined) {
    return "on CI";
  }
  if (run.branch === "main") {
    return "on main";
  }
  if (run.base === undefined) {
    return `no merge base with ${BASE_REF}`;
  }
  if (touchesEverything(run.changed)) {
    return "the change reaches outside workers/*/ and packages/*/";
  }
  return undefined;
};

/** The package folders the changed files lie in, such as `workers/todoist`. */
export const changedDirs = (changed: readonly string[]): string[] => [
  ...new Set(changed.flatMap((file) => PACKAGE_DIR.exec(file)?.[0] ?? [])),
];

/** The package folders a source imports by relative path, such as `packages/iii-effect`. */
export const importedDirs = (source: string): string[] =>
  [...source.matchAll(IMPORTED_PACKAGE)].flatMap(
    (match) => match.groups?.dir ?? []
  );

const git = (...args: string[]): string | undefined => {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf-8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return undefined;
  }
};

const lines = (text: string | undefined) =>
  (text ?? "").split("\n").filter((line) => line !== "");

const scriptSources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const at = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === "node_modules" ? [] : scriptSources(at);
    }
    return entry.name.endsWith(".ts") ? [readFileSync(at, "utf-8")] : [];
  });

/** The scope of this run. */
export const scopeOf = (args: readonly string[]): Scope => {
  const base = git("merge-base", BASE_REF, "HEAD");
  const changed =
    base === undefined
      ? []
      : [
          ...lines(git("diff", "--name-only", "--no-renames", base)),
          ...lines(git("ls-files", "--others", "--exclude-standard")),
        ];
  const why = fullBecause({
    args,
    base,
    branch: git("symbolic-ref", "--quiet", "--short", "HEAD"),
    changed,
    env: process.env,
  });
  if (why !== undefined || base === undefined) {
    return { all: true, why: why ?? "no base" };
  }
  const dirs = changedDirs(changed).filter((dir) =>
    existsSync(path.join(root, dir, "package.json"))
  );
  const packages =
    dirs.length === 0 ? [] : pnpmPackages(dirs.map((dir) => `...{./${dir}}`));
  const imported = new Set(
    scriptSources(path.join(root, "scripts")).flatMap(importedDirs)
  );
  return {
    all: false,
    base,
    packages,
    root: packages.some((item) => imported.has(item.dir)),
  };
};

/** Says what this run covers. */
export const announce = (what: string, scope: Scope): void => {
  if (scope.all) {
    console.error(`${what}: everything (${scope.why}).`);
    return;
  }
  const names = scope.packages.map((item) => item.name).join(", ");
  console.error(
    scope.packages.length === 0
      ? `${what}: nothing changed against ${BASE_REF} (${scope.base.slice(0, 8)}) inside a package. \`${ALL}\` runs everything.`
      : `${what}: only what the change can affect against ${BASE_REF} (${scope.base.slice(0, 8)}): ${names}${scope.root ? ", scripts/" : ""}. \`${ALL}\` runs everything.`
  );
};

const run = (
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = {}
): boolean =>
  spawnSync(command, args, {
    cwd: root,
    env: { ...process.env, ...env },
    stdio: "inherit",
  }).status === 0;

/**
 * oxlint's threads under the run's share of the cores (scripts/run-cores.ts), passed through
 * ultracite; tsgolint, which oxlint starts for the type-aware rules and which has no setting of
 * its own, is a Go program, held by GOMAXPROCS.
 */
export const lintCap = (cores = runCores()) =>
  cores === undefined
    ? { env: {}, threads: [] }
    : { env: { GOMAXPROCS: String(cores) }, threads: [`--threads=${cores}`] };

const check = (scope: Scope): boolean => {
  const { env, threads } = lintCap();
  if (scope.all) {
    return (
      // ultracite hands the flags to oxlint: nested configs off.
      run(
        "pnpm",
        ["exec", "ultracite", "check", ...OXLINT_FLAGS, ...threads],
        env
      ) && run(process.execPath, ["scripts/lint-counts.ts"])
    );
  }
  const paths = [
    ...scope.packages.map((item) => item.dir),
    ...(scope.root ? ["scripts"] : []),
  ];
  return (
    paths.length === 0 ||
    (run(
      "pnpm",
      ["exec", "ultracite", "check", ...OXLINT_FLAGS, ...threads, ...paths],
      env
    ) &&
      run(process.execPath, ["scripts/lint-counts.ts", "--in", ...paths]))
  );
};

/** Packages at once and Vitest's workers in each, under the run's share of the cores. */
const testCap = (cores = runCores()) => {
  if (cores === undefined) {
    return { concurrency: [], env: {} };
  }
  const { packages, workers } = testSplit(cores);
  return {
    concurrency: [`--workspace-concurrency=${packages}`],
    env: { [VITEST_WORKERS]: String(workers) },
  };
};

const test = (scope: Scope): boolean => {
  if (!scope.all && scope.packages.length === 0) {
    return true;
  }
  const { concurrency, env } = testCap();
  const filters = scope.all
    ? []
    : scope.packages.flatMap((item) => ["--filter", item.name]);
  // The workspace stays silent for `pnpm call`. Show package output only for tests.
  return run(
    "pnpm",
    [
      "-r",
      "--reporter=append-only",
      ...concurrency,
      "--if-present",
      ...filters,
      "test",
    ],
    env
  );
};

if (import.meta.main) {
  const [what, ...args] = process.argv.slice(2);
  const unknown = args.filter((arg) => arg !== ALL);
  if ((what !== "check" && what !== "test") || unknown.length > 0) {
    console.error(`Usage: node scripts/scope.ts check|test [${ALL}]`);
    process.exit(2);
  }
  const scope = scopeOf(args);
  announce(what, scope);
  process.exitCode = (what === "check" ? check(scope) : test(scope)) ? 0 : 1;
}
