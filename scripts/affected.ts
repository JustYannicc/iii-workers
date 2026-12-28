// What a change can affect, for CI: which packages to test, split into shards, and which workers
// to pack. A change that stays inside `workers/*/` and `packages/*/` affects those packages and
// everything that depends on them, as pnpm's `...[<ref>]` filter selects them; a change anywhere
// else (the root manifest, a tsconfig, `scripts/`, `.github/`, the lint config) can affect every
// package, so it selects everything, but for what no package reads (readByNoPackage) and a lockfile
// that only links changed packages to others here (affected-lock.ts). The lander proves every package
// whatever the change touches.
//   node scripts/affected.ts                  everything
//   node scripts/affected.ts --since <ref>    what changed since the merge base with <ref>
// In GitHub Actions it writes `everything`, `shards` and `workers` to $GITHUB_OUTPUT.
// A shard runs its packages one at a time, each Vitest with the runner's cores to itself, so the
// packages are dealt by how long their tests take (test-weights.json: seconds on CI's runners, one
// package at a time, from a run's log groups; a package not listed counts as DEFAULT_SECONDS),
// the longest first onto the shard with the least so far. A package in PARTS is dealt in parts.
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import path from "node:path";

import weights from "./test-weights.json" with { type: "json" };

const root = path.resolve(import.meta.dirname, "..");
const SHARD_SIZE = 10;
const MAX_SHARDS = 6;
// About what one shard is given while there are shards left: seven of the twenty minutes ci.yml
// allows it, since a slow runner takes half as long again and a job has its setup and its own checks.
const SHARD_SECONDS = 420;
// A package's seconds when test-weights.json does not list it, and the tests of scripts/.
const DEFAULT_SECONDS = 3;
const SCRIPTS_SECONDS = 45;
const SECONDS: Readonly<Record<string, number>> = weights;
// Packages whose tests need Python: their shard gets uv. Anki's environment is made by CI's own
// step (`pnpm --filter anki python`); provider-sherpa's test script makes its own.
const PYTHON_PACKAGES = new Set(["anki", "provider-sherpa"]);
// Packages whose tests alone take longer than a shard's share of all: dealt in this many parts by
// Vitest's `--shard`, which gives each test file to exactly one of them.
const PARTS = new Map([["gateway", 2]]);
const INSIDE_A_PACKAGE = /^(?:workers|packages)\/[^/]+\//u;

// Read by scripts/ alone, whose tests and checks run on every change: the documentation, the lint
// counts, the lists of rules' exceptions, and the tests of scripts/ themselves.
const READ_BY_NO_PACKAGE =
  /^(?:docs\/.+|[^/]+\.md|lint-counts\.json|scripts\/on-behalf\/[^/]+\.json|scripts\/[^/]+-pending\.json|scripts\/[^/]+\.test\.ts)$/u;

/** Whether a file outside every package is one no package's tests, bundle or start can depend on. */
export const readByNoPackage = (file: string): boolean =>
  READ_BY_NO_PACKAGE.test(file);

const LOCKFILE = "pnpm-lock.yaml";

export interface Package {
  readonly name: string;
  /** Relative to the repository root, such as `workers/anki`. */
  readonly dir: string;
}

export interface Shard {
  /** Such as `1 of 4`. */
  readonly shard: string;
  /** Package names, separated by spaces; empty when no package is selected. */
  readonly packages: string;
  /** Parts of a package's tests, such as `gateway:1/2`, separated by spaces; mostly empty. */
  readonly parts: string;
  readonly python: boolean;
  /** Whether this shard also runs the tests of `scripts/`. */
  readonly scripts: boolean;
}

export interface Plan {
  readonly everything: boolean;
  readonly shards: readonly Shard[];
  /** Worker folders to pack, separated by spaces. */
  readonly workers: string;
}

/** Whether a changed file lies outside every package, so the change can affect all of them. */
export const touchesEverything = (files: readonly string[]): boolean =>
  files.some((file) => !INSIDE_A_PACKAGE.test(file));

/**
 * Names dealt into at most MAX_SHARDS shards (always one), as many as SHARD_SIZE names or
 * SHARD_SECONDS each ask for, the longest-running first onto the shard with the fewest seconds so
 * far; the first shard starts with scripts/.
 */
export const shardsOf = (
  names: readonly string[],
  seconds: Readonly<Record<string, number>> = SECONDS
): Shard[] => {
  const secondsOf = (name: string) => seconds[name] ?? DEFAULT_SECONDS;
  let total = SCRIPTS_SECONDS;
  for (const name of names) {
    total += secondsOf(name);
  }
  const count = Math.min(
    MAX_SHARDS,
    // No more shards than packages.
    Math.max(1, names.length),
    Math.max(
      Math.ceil(names.length / SHARD_SIZE),
      Math.ceil(total / SHARD_SECONDS)
    )
  );
  // One shard would run every part itself, so there a package stays whole.
  const longestFirst = names
    .flatMap((name) => {
      const parts = count === 1 ? 1 : (PARTS.get(name) ?? 1);
      return Array.from({ length: parts }, (_, index) => ({
        name,
        part: parts === 1 ? "" : `${name}:${index + 1}/${parts}`,
        seconds: secondsOf(name) / parts,
      }));
    })
    .toSorted(
      (a, b) =>
        b.seconds - a.seconds ||
        a.name.localeCompare(b.name) ||
        a.part.localeCompare(b.part)
    );
  const groups: { names: string[]; parts: string[]; seconds: number }[] =
    Array.from({ length: count }, (_, index) => ({
      names: [],
      parts: [],
      seconds: index === 0 ? SCRIPTS_SECONDS : 0,
    }));
  for (const { name, part, seconds: takes } of longestFirst) {
    let [lightest] = groups;
    for (const group of groups) {
      if (lightest === undefined || group.seconds < lightest.seconds) {
        lightest = group;
      }
    }
    if (lightest !== undefined) {
      if (part === "") {
        lightest.names.push(name);
      } else {
        lightest.parts.push(part);
      }
      lightest.seconds += takes;
    }
  }
  return groups.map((group, index) => ({
    packages: group.names.toSorted().join(" "),
    parts: group.parts.toSorted().join(" "),
    python: group.names.some((name) => PYTHON_PACKAGES.has(name)),
    scripts: index === 0,
    shard: `${index + 1} of ${count}`,
  }));
};

// These pages are imported by the browser tests, not by the library. A workspace dependency
// in the reverse direction would make a cycle.
const testPackages = (packages: readonly Package[]) => {
  const names = new Set(packages.map((item) => item.name));
  if (["aws", "capture", "sample-service"].some((name) => names.has(name))) {
    names.add("iii-effect-ui");
  }
  return [...names];
};

/** The plan for the selected packages. */
export const planFor = (
  everything: boolean,
  packages: readonly Package[]
): Plan => ({
  everything,
  shards: shardsOf(testPackages(packages)),
  workers: packages
    .flatMap((item) =>
      item.dir.startsWith("workers/") ? [path.basename(item.dir)] : []
    )
    .toSorted()
    .join(" "),
});

const git = (...args: string[]) =>
  execFileSync("git", args, {
    cwd: root,
    encoding: "utf-8",
    maxBuffer: 64 * 1024 * 1024,
  }).trim();

const isPackage = (value: unknown): value is { name: string; path: string } =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  typeof value.name === "string" &&
  "path" in value &&
  typeof value.path === "string";

/** The workspace's packages pnpm selects, the root left out. */
export const pnpmPackages = (filters: readonly string[] = []): Package[] => {
  const output = execFileSync(
    "pnpm",
    [
      "ls",
      "--recursive",
      "--depth",
      "-1",
      "--json",
      ...filters.flatMap((item) => ["--filter", item]),
    ],
    { cwd: root, encoding: "utf-8" }
  );
  const listed: unknown = JSON.parse(output);
  // pnpm prints real paths; the checkout may sit behind a symlink.
  const real = realpathSync(root);
  return (Array.isArray(listed) ? listed : [])
    .filter(isPackage)
    .map((item) => ({
      dir: path.relative(real, item.path).split(path.sep).join("/"),
      name: item.name,
    }))
    .filter((item) => item.dir !== "");
};

// Every folder under workers/, as the loop CI ran before packed them.
const allWorkerFolders = (): Package[] =>
  readdirSync(path.join(root, "workers"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ dir: `workers/${entry.name}`, name: entry.name }));

type OnlyLinks = (
  before: string,
  after: string,
  changedDirs: ReadonlySet<string>
) => boolean;

const plan = (since: string | undefined, onlyLinks: OnlyLinks): Plan => {
  if (since === undefined) {
    return {
      ...planFor(true, pnpmPackages()),
      workers: planFor(true, allWorkerFolders()).workers,
    };
  }
  const base = git("merge-base", since, "HEAD");
  const changed = git("diff", "--name-only", "--no-renames", base)
    .split("\n")
    .filter((file) => file !== "");
  const changedDirs = new Set(
    changed.map((file) => file.split("/").slice(0, 2).join("/"))
  );
  const linksOnly =
    changed.includes(LOCKFILE) &&
    onlyLinks(
      git("show", `${base}:${LOCKFILE}`),
      readFileSync(path.join(root, LOCKFILE), "utf-8"),
      changedDirs
    );
  const reaching = changed.filter(
    (file) => !readByNoPackage(file) && !(linksOnly && file === LOCKFILE)
  );
  if (touchesEverything(reaching)) {
    return plan(undefined, onlyLinks);
  }
  return planFor(false, pnpmPackages([`...[${base}]`]));
};

if (import.meta.main) {
  const flag = process.argv.indexOf("--since");
  const since = flag === -1 ? undefined : process.argv[flag + 1];
  if (flag !== -1 && (since === undefined || since === "")) {
    console.error("usage: node scripts/affected.ts [--since <ref>]");
    process.exit(2);
  }
  // Loaded here: scripts/scope.ts imports this file where no package is installed.
  const { onlyLinks } = await import("./affected-lock.ts");
  const result = plan(since, onlyLinks);
  console.log(
    result.everything
      ? "Everything: the change can reach every package, or there is no base."
      : "Only what the change can affect:"
  );
  for (const shard of result.shards) {
    const tested = [shard.packages, shard.parts].filter((part) => part !== "");
    console.log(
      `  tests ${shard.shard}: ${tested.join(" ") || "(no package)"}`
    );
  }
  console.log(`  pack: ${result.workers || "(no worker)"}`);
  const output = process.env.GITHUB_OUTPUT;
  if (output !== undefined && existsSync(output)) {
    appendFileSync(
      output,
      `everything=${result.everything}\nshards=${JSON.stringify(result.shards)}\nworkers=${result.workers}\n`
    );
  }
}
