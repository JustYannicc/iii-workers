// What a change can affect, for CI: which packages to test, split into shards, and which workers
// to pack. A change that stays inside `workers/*/` and `packages/*/` affects those packages and
// everything that depends on them, as pnpm's `...[<ref>]` filter selects them; a change anywhere
// else (the root manifest, the lockfile, a tsconfig, `scripts/`, `.github/`, the lint config) can
// affect every package, so it selects everything.
//   node scripts/affected.ts                  everything
//   node scripts/affected.ts --since <ref>    what changed since the merge base with <ref>
// In GitHub Actions it writes `everything`, `shards` and `workers` to $GITHUB_OUTPUT.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, realpathSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const SHARD_SIZE = 10;
const MAX_SHARDS = 4;
// Packages whose tests need Python, installed by `pnpm --filter anki python`.
const PYTHON_PACKAGES = new Set(["anki"]);
const INSIDE_A_PACKAGE = /^(?:workers|packages)\/[^/]+\//u;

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

/** Sorted names dealt round-robin into at most MAX_SHARDS shards of about SHARD_SIZE; always one. */
export const shardsOf = (names: readonly string[]): Shard[] => {
  const sorted = [...names].toSorted();
  const count = Math.min(
    MAX_SHARDS,
    Math.max(1, Math.ceil(sorted.length / SHARD_SIZE))
  );
  const groups: string[][] = Array.from({ length: count }, () => []);
  for (const [index, name] of sorted.entries()) {
    groups[index % count]?.push(name);
  }
  return groups.map((group, index) => ({
    packages: group.join(" "),
    python: group.some((name) => PYTHON_PACKAGES.has(name)),
    scripts: index === 0,
    shard: `${index + 1} of ${count}`,
  }));
};

/** The plan for the selected packages. */
export const planFor = (
  everything: boolean,
  packages: readonly Package[]
): Plan => ({
  everything,
  shards: shardsOf(packages.map((item) => item.name)),
  workers: packages
    .flatMap((item) =>
      item.dir.startsWith("workers/") ? [path.basename(item.dir)] : []
    )
    .toSorted()
    .join(" "),
});

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: root, encoding: "utf-8" }).trim();

const isPackage = (value: unknown): value is { name: string; path: string } =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  typeof value.name === "string" &&
  "path" in value &&
  typeof value.path === "string";

/** The workspace's packages pnpm selects, the root left out. */
export const pnpmPackages = (filter?: string): Package[] => {
  const args = ["ls", "--recursive", "--depth", "-1", "--json"];
  const output = execFileSync(
    "pnpm",
    filter === undefined ? args : [...args, "--filter", filter],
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

const plan = (since: string | undefined): Plan => {
  if (since === undefined) {
    return {
      ...planFor(true, pnpmPackages()),
      workers: planFor(true, allWorkerFolders()).workers,
    };
  }
  const base = git("merge-base", since, "HEAD");
  const changed = git("diff", "--name-only", base)
    .split("\n")
    .filter((file) => file !== "");
  if (touchesEverything(changed)) {
    return plan(undefined);
  }
  return planFor(false, pnpmPackages(`...[${base}]`));
};

if (import.meta.main) {
  const flag = process.argv.indexOf("--since");
  const since = flag === -1 ? undefined : process.argv[flag + 1];
  if (flag !== -1 && (since === undefined || since === "")) {
    console.error("usage: node scripts/affected.ts [--since <ref>]");
    process.exit(2);
  }
  const result = plan(since);
  console.log(
    result.everything
      ? "Everything: the change reaches outside workers/*/ and packages/*/, or there is no base."
      : "Only what the change can affect:"
  );
  for (const shard of result.shards) {
    console.log(`  tests ${shard.shard}: ${shard.packages || "(no package)"}`);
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
