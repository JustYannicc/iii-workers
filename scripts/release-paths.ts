// Whether a change touches what the managed release holds, for the lander's proof (ci.yml): such a
// pull request has the release rehearsed on ARM64 (release-linux.yml) before it lands.
//   node scripts/release-paths.ts <from> <to>   writes `release=true` or `release=false` to
//                                               $GITHUB_OUTPUT
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";

/** What the release is built from; a rename counts under both names. */
export const RELEASE_PATHS: readonly string[] = [
  ".github/workflows/release-linux.yml",
  ".node-version",
  "examples/cliproxy/**",
  "examples/pool-runtime/assemble.py",
  "examples/pool-runtime/check-zone.mjs",
  "examples/pool-runtime/managed/**",
  "examples/pool-runtime/offline_stock.py",
  "examples/pool-runtime/restrict.c",
  "examples/pool-runtime/supervise.py",
  "examples/pool-runtime/worker-compose.lock",
  "package.json",
  "packages/health-contract/**",
  "packages/iii-effect-adapters/src/egress-contracts.ts",
  "packages/iii-effect-adapters/src/generation.ts",
  "packages/iii-effect-adapters/src/managed-postgres.ts",
  "packages/iii-effect-adapters/src/pool-*.ts",
  "packages/iii-effect-adapters/src/postgres-transport.ts",
  "packages/iii-effect-adapters/src/private-sql.ts",
  "packages/iii-effect-adapters/src/writer-lease.ts",
  "packages/managed-contract/**",
  "packages/pool-restore/**",
  "packages/pool-routing/**",
  "packages/pools-cli/package.json",
  "packages/pools-tools/**",
  "packages/unix-peer/**",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "scripts/bundle.ts",
  "scripts/gateway-bundle.ts",
  "scripts/iii-release.json",
  "scripts/pack-worker.ts",
  "scripts/settings-asset.ts",
  "scripts/source-tree.ts",
  "scripts/stock-workers.ts",
  "scripts/tarball.ts",
  "scripts/templates.ts",
  "scripts/worker-docs.ts",
  "scripts/worker-shape.ts",
  "workers/access/**",
  "workers/events/**",
  "workers/gateway/**",
  "workers/ledger/**",
  "workers/onepassword/README.md",
  "workers/pools/**",
  "workers/watch/**",
];

const WORKER_TESTS = "workers/*/tests/**";

export const touchesRelease = (files: readonly string[]): boolean =>
  files.some(
    (file) =>
      !path.matchesGlob(file, WORKER_TESTS) &&
      RELEASE_PATHS.some((glob) => path.matchesGlob(file, glob))
  );

if (import.meta.main) {
  const [from, to] = process.argv.slice(2);
  if (from === undefined || to === undefined) {
    throw new Error("Usage: node scripts/release-paths.ts <from> <to>");
  }
  const files = execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", "-z", from, to],
    { encoding: "utf-8" }
  )
    .split("\0")
    .filter((file) => file !== "");
  const line = `release=${touchesRelease(files)}`;
  console.log(line);
  const output = process.env.GITHUB_OUTPUT;
  if (output !== undefined) {
    appendFileSync(output, `${line}\n`);
  }
}
