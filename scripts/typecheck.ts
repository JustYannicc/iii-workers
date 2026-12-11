// The type check: tsc, the gate, and the Effect-patched tsrs beside it, on every project.
//   pnpm typecheck                              the root's (scripts/) and every package's
//   node scripts/typecheck.ts workers/greeter   one package's
// A project is a `-p <tsconfig>` of a package's `typecheck` script (`tsc --noEmit -p …`), plus the
// root's tsconfig.json. It fails when tsc reports anything; when tsrs reports one of Effect's
// diagnostics (TS377xxx) at error or warning; and when the two report different plain TypeScript
// diagnostics, printing both. tsrs is a release candidate in a 0.x package, so tsc stays the gate
// until both are stable and CI has seen them agree for a while. Every project runs before it
// fails, so a branch sees all of its findings at once.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import {
  isRecord,
  projectsOf,
  readJson,
  text as textOf,
  TYPECHECK,
} from "./worker-shape.ts";

const root = path.resolve(import.meta.dirname, "..");
const TSC = path.join(root, "node_modules/typescript/bin/tsc");
/** effect-tsgo's entry, from its package.json: the 0.x package may move it. */
const EFFECT_TSGO = (() => {
  const manifest = createRequire(import.meta.filename).resolve(
    "@effect/tsgo/package.json"
  );
  const { bin } = readJson(manifest);
  return path.join(
    path.dirname(manifest),
    textOf(isRecord(bin) ? bin["effect-tsgo"] : bin)
  );
})();

const DIAGNOSTIC =
  /^(?:(?<file>.+)\((?<line>\d+),(?<column>\d+)\): )?(?<category>error|warning|suggestion|message) TS(?<code>\d+): /u;

/**
 * A checker's report: TypeScript's own diagnostics, and Effect's that fail the check (errors and
 * warnings), each with its lines.
 */
export const diagnosticsOf = (output: string) => {
  const plain = new Map<string, string[]>();
  const effect = new Map<string, string[]>();
  let current: string[] | undefined;
  for (const line of output.split("\n")) {
    const found = DIAGNOSTIC.exec(line)?.groups;
    if (found === undefined) {
      // A message's further lines are indented under it.
      if (current !== undefined && /^\s+\S/u.test(line)) {
        current.push(line);
      }
      continue;
    }
    const where =
      found.file === undefined
        ? ""
        : `${found.file}(${found.line},${found.column}): `;
    const key = `${where}${found.category} TS${found.code}`;
    const isEffect = found.code?.startsWith("377") === true;
    // Effect's suggestions and messages never fail the check, so they are not kept.
    if (
      isEffect &&
      (found.category === "suggestion" || found.category === "message")
    ) {
      current = undefined;
      continue;
    }
    const into = isEffect ? effect : plain;
    current = into.get(key) ?? [];
    current.push(line);
    into.set(key, current);
  }
  return { effect, plain };
};

/** Where @effect/tsgo ships tsrs (its launcher's list; it publishes other platform packages too). */
const TSRS_TARGETS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "linux-x64-gnu",
  "linux-arm64-gnu",
  "win32-x64",
  "win32-arm64",
]);

/** The tsrs build a platform needs: Linux builds are per C library, glibc ("gnu") or musl. */
export const tsrsTarget = (
  platform: string,
  arch: string,
  glibc: unknown
): string => {
  let libc = "";
  if (platform === "linux") {
    libc = glibc === undefined ? "-musl" : "-gnu";
  }
  return `${platform}-${arch}${libc}`;
};

/** Whether @effect/tsgo ships tsrs for `target`. */
export const shipsTsrs = (target: string) => TSRS_TARGETS.has(target);

/**
 * Where tsrs runs: `skip` names a platform @effect/tsgo ships no tsrs for; `broken` says its build
 * for this platform is missing from node_modules, which fails the check rather than pass unchecked.
 */
const tsrsHere = (): { skip?: string; broken?: string } => {
  const report: unknown = process.report.getReport();
  const header =
    isRecord(report) && isRecord(report.header) ? report.header : {};
  const target = tsrsTarget(
    process.platform,
    process.arch,
    header.glibcVersionRuntime
  );
  if (!shipsTsrs(target)) {
    return {
      skip: `tsrs skipped on ${target}, for which @effect/tsgo ships no tsrs; tsc still checks.`,
    };
  }
  const platformPackage = `@effect/tsgo-${process.platform}-${process.arch}`;
  try {
    // From where pnpm keeps @effect/tsgo, beside its platform packages.
    createRequire(realpathSync(EFFECT_TSGO)).resolve(
      `${platformPackage}/package.json`
    );
    return {};
  } catch {
    return {
      broken: `${platformPackage} is not installed, though @effect/tsgo ships tsrs for ${target}: an optional dependency that failed to install. Fix: pnpm install`,
    };
  }
};

interface Checked {
  readonly exitCode: number;
  readonly output: string;
}

const check = async (
  args: readonly string[],
  cwd: string
): Promise<Checked> => {
  const child = spawn(process.execPath, args, {
    cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const [stdout, stderr] = await Promise.all([
    text(child.stdout),
    text(child.stderr),
    once(child, "close"),
  ]);
  return {
    // null when a signal ended it.
    exitCode: child.exitCode ?? 1,
    output: `${stdout}${stderr}`,
  };
};

const shown = (output: string) =>
  output.trim() === "" ? "(nothing)" : output.trimEnd();

/** A floating Effect that tsrs must report, or Effect's diagnostics did not load. */
const CANARY = {
  dir: "packages/iii-effect",
  tsconfig: "typecheck-canary/tsconfig.json",
};
const FLOATING_EFFECT = "TS377001";

/** The problem when the canary's floating Effect went unreported. */
export const canaryProblem = (tsrs: Checked): string[] =>
  tsrs.output.includes(FLOATING_EFFECT)
    ? []
    : [
        `${CANARY.dir}/${CANARY.tsconfig}: tsrs did not report the canary's floating Effect (${FLOATING_EFFECT}), so Effect's diagnostics did not load and their silence means nothing. Fix: check tsconfig.effect.json and the @effect/tsgo install.\n${shown(tsrs.output)}`,
      ];

/** The problems of one project: what tsc reports, Effect's findings, and any disagreement. */
export const projectProblems = (
  name: string,
  tsc: Checked,
  tsrs: Checked | undefined
): string[] => {
  const ours = diagnosticsOf(tsc.output);
  const problems: string[] = [];
  if (tsc.exitCode !== 0 || ours.plain.size > 0) {
    problems.push(`${name}: tsc fails.\n${tsc.output.trimEnd()}`);
  }
  if (tsrs === undefined) {
    return problems;
  }
  const theirs = diagnosticsOf(tsrs.output);
  const effect = [...theirs.effect.values()].flat();
  if (effect.length > 0) {
    problems.push(
      `${name}: Effect's diagnostics (tsrs). Fix them, or keep one on purpose as AGENTS.md says.\n${effect.join("\n")}`
    );
  }
  const same =
    ours.plain.size === theirs.plain.size &&
    [...ours.plain.keys()].every((key) => theirs.plain.has(key));
  if (!same) {
    problems.push(
      `${name}: tsc and tsrs disagree on TypeScript's own diagnostics; tsc is the gate, so report this to tsrs or @effect/tsgo.\n--- tsc\n${shown(tsc.output)}\n--- tsrs\n${shown(tsrs.output)}`
    );
  } else if (
    tsrs.exitCode !== 0 &&
    theirs.plain.size === 0 &&
    effect.length === 0
  ) {
    problems.push(
      `${name}: tsrs exited ${tsrs.exitCode} without a diagnostic.\n${tsrs.output.trimEnd()}`
    );
  }
  return problems;
};

/** Runs `tasks` with at most `limit` at a time; the results in their order. */
const pooled = async <A>(
  tasks: readonly (() => Promise<A>)[],
  limit: number
): Promise<A[]> => {
  const results: A[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    const index = next;
    next += 1;
    const task = tasks[index];
    if (task !== undefined) {
      results[index] = await task();
      await worker();
    }
  };
  await Promise.all(Array.from({ length: limit }, worker));
  return results;
};

const packagesOf = (given: readonly string[]): string[] =>
  given.length > 0
    ? given.map((dir) => dir.replace(/\/$/u, ""))
    : ["packages", "workers"].flatMap((group) =>
        readdirSync(path.join(root, group), { withFileTypes: true })
          .filter(
            (entry) =>
              entry.isDirectory() &&
              existsSync(path.join(root, group, entry.name, "package.json"))
          )
          .map((entry) => `${group}/${entry.name}`)
      );

const main = async () => {
  const given = process.argv.slice(2);
  const unreadable: string[] = [];
  const projects = [
    ...(given.length > 0 ? [] : [{ dir: ".", tsconfig: "tsconfig.json" }]),
    ...packagesOf(given).flatMap((dir) => {
      const { scripts } = readJson(path.join(root, dir, "package.json"));
      const found = projectsOf(
        textOf(isRecord(scripts) ? scripts.typecheck : undefined)
      );
      if (found === undefined) {
        unreadable.push(
          `${dir}: its typecheck script is not \`tsc --noEmit -p <tsconfig>\` (\`&&\` for more), so no project of it is checked. Fix: "typecheck": "${TYPECHECK}"`
        );
        return [];
      }
      return found.map((tsconfig) => ({ dir, tsconfig }));
    }),
  ];
  const { skip, broken } = tsrsHere();
  if (skip !== undefined) {
    console.log(skip);
  }
  if (broken !== undefined) {
    unreadable.push(broken);
  }
  const runTsrs = skip === undefined && broken === undefined;
  const started = performance.now();
  const problems = await pooled(
    projects.map(({ dir, tsconfig }) => async () => {
      const cwd = path.join(root, dir);
      const args = ["--noEmit", "--pretty", "false", "-p", tsconfig];
      const [tsc, tsrs] = await Promise.all([
        check([TSC, ...args], cwd),
        runTsrs
          ? check([EFFECT_TSGO, "tsrs", ...args], cwd)
          : Promise.resolve(undefined),
      ]);
      return projectProblems(path.join(dir, tsconfig), tsc, tsrs);
    }),
    Math.max(2, Math.floor(availableParallelism() / 2))
  );
  const canary = runTsrs
    ? canaryProblem(
        await check(
          [
            EFFECT_TSGO,
            "tsrs",
            "--noEmit",
            "--pretty",
            "false",
            "-p",
            CANARY.tsconfig,
          ],
          path.join(root, CANARY.dir)
        )
      )
    : [];
  const all = [...unreadable, ...canary, ...problems.flat()];
  for (const problem of all) {
    console.error(`\n${problem}`);
  }
  const seconds = ((performance.now() - started) / 1000).toFixed(1);
  if (all.length > 0) {
    console.error(
      `\n${all.length} problem${all.length === 1 ? "" : "s"} in ${projects.length} projects (${seconds} s).`
    );
    // Not process.exit: a long report piped on macOS could be cut off.
    process.exitCode = 1;
    return;
  }
  console.log(
    `${projects.length} projects: tsc passes${runTsrs ? ", tsrs agrees, and Effect's diagnostics are clean" : ""} (${seconds} s).`
  );
};

if (import.meta.main) {
  await main();
}
