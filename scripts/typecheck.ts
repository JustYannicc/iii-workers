// The type check: tsc, the gate, and the Effect-patched tsrs beside it, on every project.
//   pnpm typecheck                              on a branch, what the change can affect
//                                               (scripts/scope.ts); on main, CI and pnpm land,
//                                               the root's (scripts/) and every package's
//   pnpm typecheck --all                        the root's and every package's
//   node scripts/typecheck.ts workers/greeter   one package's
// A project is a `-p <tsconfig>` of a package's `typecheck` script (`tsc --noEmit -p …`), plus the
// root's tsconfig.json. It fails when tsc reports anything, and when tsrs reports one of Effect's
// diagnostics (TS377xxx) at error or warning. When the two report different plain TypeScript
// diagnostics it prints both as a warning: tsrs is a release candidate in a 0.x package, so tsc
// stays the gate, and a disagreement becomes a failure only once main has gone a while without one.
// Every project runs before it fails, so a branch sees all of its findings at once.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { availableParallelism } from "node:os";
import path from "node:path";
import { text } from "node:stream/consumers";

import { pnpmPackages } from "./affected.ts";
import { ONE_THREAD, runCores, typecheckProjects } from "./run-cores.ts";
import { ALL, announce, scopeOf } from "./scope.ts";
import { tsrsCommand, tsrsHere } from "./tsrs.ts";
import {
  isRecord,
  projectsOf,
  readJson,
  text as textOf,
  TYPECHECK,
} from "./worker-shape.ts";

const root = path.resolve(import.meta.dirname, "..");
const TSC = path.join(root, "node_modules/typescript/bin/tsc");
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

interface Checked {
  readonly exitCode: number;
  readonly output: string;
}

// Under a heavy run's share of the cores (scripts/run-cores.ts), tsc and tsrs run on one thread
// each, half as many projects at once as the share; uncapped, half the machine's cores.
const cores = runCores();
const childEnv =
  cores === undefined ? process.env : { ...process.env, ...ONE_THREAD };
const atOnce =
  cores === undefined
    ? Math.max(2, Math.floor(availableParallelism() / 2))
    : typecheckProjects(cores);

const check = async (
  [command = process.execPath, ...args]: readonly string[],
  cwd: string
): Promise<Checked> => {
  const child = spawn(command, args, {
    cwd,
    env: childEnv,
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

/**
 * Floating Effects tsrs must report, or Effect's diagnostics did not load: one configured as a
 * package is (tsconfig.base.json), one as a worker's page is (iii's console config beside
 * tsconfig.effect.json).
 */
const CANARIES = [
  { dir: "packages/iii-effect", tsconfig: "typecheck-canary/tsconfig.json" },
  { dir: "packages/iii-effect-ui", tsconfig: "typecheck-canary/tsconfig.json" },
];
const FLOATING_EFFECT = "TS377001";

/** The problem when the canary's floating Effect went unreported. */
export const canaryProblem = (name: string, tsrs: Checked): string[] =>
  tsrs.output.includes(FLOATING_EFFECT)
    ? []
    : [
        `${name}: tsrs did not report the canary's floating Effect (${FLOATING_EFFECT}), so Effect's diagnostics did not load and their silence means nothing. Fix: check tsconfig.effect.json and the @effect/tsgo install.\n${shown(tsrs.output)}`,
      ];

/**
 * What one project's run found: failures (tsc's diagnostics, Effect's, a tsrs that crashed) and
 * warnings (a TypeScript diagnostic tsc and tsrs report differently).
 */
export interface ProjectFindings {
  readonly failures: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * One project's findings. tsc is the gate; Effect's diagnostics fail on their own. A disagreement
 * between the two on TypeScript's own diagnostics only warns for now, until main has gone a while
 * without one; then it fails.
 */
export const projectFindings = (
  name: string,
  tsc: Checked,
  tsrs: Checked | undefined
): ProjectFindings => {
  const ours = diagnosticsOf(tsc.output);
  const failures: string[] = [];
  const warnings: string[] = [];
  if (tsc.exitCode !== 0 || ours.plain.size > 0) {
    failures.push(`${name}: tsc fails.\n${tsc.output.trimEnd()}`);
  }
  if (tsrs === undefined) {
    return { failures, warnings };
  }
  const theirs = diagnosticsOf(tsrs.output);
  const effect = [...theirs.effect.values()].flat();
  if (effect.length > 0) {
    failures.push(
      `${name}: Effect's diagnostics (tsrs). Fix them, or keep one on purpose as AGENTS.md says.\n${effect.join("\n")}`
    );
  }
  const same =
    ours.plain.size === theirs.plain.size &&
    [...ours.plain.keys()].every((key) => theirs.plain.has(key));
  if (!same) {
    warnings.push(
      `${name}: tsc and tsrs disagree on TypeScript's own diagnostics. tsc is the gate, so this warns; report it to tsrs or @effect/tsgo.\n--- tsc\n${shown(tsc.output)}\n--- tsrs\n${shown(tsrs.output)}`
    );
  } else if (
    tsrs.exitCode !== 0 &&
    theirs.plain.size === 0 &&
    effect.length === 0
  ) {
    failures.push(
      `${name}: tsrs exited ${tsrs.exitCode} without a diagnostic, so Effect's diagnostics are unknown.\n${tsrs.output.trimEnd()}`
    );
  }
  return { failures, warnings };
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

/**
 * The folders to check: the packages given; else the scope's packages, with the root (`.`) when
 * the scope has it; else the root and every package of the workspace, as pnpm lists them.
 */
const foldersOf = (args: readonly string[]): string[] => {
  const given = args.filter((arg) => arg !== ALL);
  if (given.length > 0) {
    return given.map((dir) => dir.replace(/\/$/u, ""));
  }
  const scope = scopeOf(args);
  announce("typecheck", scope);
  if (scope.all) {
    return [".", ...pnpmPackages().map((item) => item.dir)];
  }
  return [
    ...(scope.root ? ["."] : []),
    ...scope.packages.map((item) => item.dir),
  ];
};

const main = async () => {
  const unreadable: string[] = [];
  const folders = foldersOf(process.argv.slice(2));
  const projects = [
    ...(folders.includes(".") ? [{ dir: ".", tsconfig: "tsconfig.json" }] : []),
    ...folders
      .filter((dir) => dir !== ".")
      .flatMap((dir) => {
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
  if (projects.length === 0 && unreadable.length === 0) {
    return;
  }
  const { skip, broken } = tsrsHere();
  if (skip !== undefined) {
    console.log(skip);
  }
  if (broken !== undefined) {
    unreadable.push(broken);
  }
  const runTsrs = skip === undefined && broken === undefined;
  const tsrsRun = runTsrs ? tsrsCommand() : [];
  const started = performance.now();
  const findings = await pooled(
    projects.map(({ dir, tsconfig }) => async () => {
      const cwd = path.join(root, dir);
      const args = ["--noEmit", "--pretty", "false", "-p", tsconfig];
      const [tsc, tsrs] = await Promise.all([
        check([process.execPath, TSC, ...args], cwd),
        runTsrs
          ? check([...tsrsRun, ...args], cwd)
          : Promise.resolve(undefined),
      ]);
      return projectFindings(path.join(dir, tsconfig), tsc, tsrs);
    }),
    atOnce
  );
  const canaries = runTsrs
    ? await Promise.all(
        CANARIES.map(async ({ dir, tsconfig }) =>
          canaryProblem(
            path.join(dir, tsconfig),
            await check(
              [...tsrsRun, "--noEmit", "--pretty", "false", "-p", tsconfig],
              path.join(root, dir)
            )
          )
        )
      )
    : [];
  const warnings = findings.flatMap((found) => found.warnings);
  for (const warning of warnings) {
    console.error(`\nwarning: ${warning}`);
  }
  const all = [
    ...unreadable,
    ...canaries.flat(),
    ...findings.flatMap((found) => found.failures),
  ];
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
  const agreement =
    warnings.length === 0
      ? "tsrs agrees"
      : `tsrs disagrees on ${warnings.length} (warned above)`;
  console.log(
    `${projects.length} projects: tsc passes${runTsrs ? `, ${agreement}, and Effect's diagnostics are clean` : ""} (${seconds} s).`
  );
};

if (import.meta.main) {
  await main();
}
