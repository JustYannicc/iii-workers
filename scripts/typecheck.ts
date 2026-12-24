// The type check: the Effect-patched tsrs on every project, and on CI tsc, the gate, beside it.
//   pnpm typecheck                    on a branch, what the change can affect (scripts/scope.ts); on
//                                     main and CI, the root's (scripts/) and every package's
//   pnpm typecheck --all              the root's and every package's
//   pnpm typecheck workers/greeter    one package's
//   pnpm typecheck --tsc              with tsc beside it, as CI runs it; goes with any of these
// Off CI tsrs runs alone: it takes a fraction of tsc's time and memory, and it is what reports
// Effect's diagnostics. Where @effect/tsgo ships no tsrs, tsc runs alone.
// A project is a `-p <tsconfig>` of a package's `typecheck` script (`tsc --noEmit -p …`), plus the
// root's tsconfig.json. It fails when a checker reports a TypeScript error, when tsrs reports one of
// Effect's diagnostics (TS377xxx) at error or warning, and, where both run, when they report
// different TypeScript diagnostics: what passes here must pass on CI, so a difference is a finding.
// Every project runs before it fails, so a branch sees all of its findings at once; only a tsrs
// build missing from node_modules stops it before any does.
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

/** What a shell gives a process a signal ended, before adding the signal's number. */
const SIGNALLED = 128;

interface Checked {
  readonly exitCode: number;
  readonly output: string;
}

// Under a heavy run's share of the cores (scripts/run-cores.ts), each checker runs on one thread,
// as many at once as the share; uncapped, half as many projects at once as the machine's cores.
const cores = runCores();
const childEnv =
  cores === undefined ? process.env : { ...process.env, ...ONE_THREAD };
const projectsAtOnce = (checkers: number) =>
  cores === undefined
    ? Math.max(2, Math.floor(availableParallelism() / 2))
    : typecheckProjects(cores, checkers);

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
    // null when a signal ended it, which is no checker's own exit code.
    exitCode: child.exitCode ?? SIGNALLED,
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

/** What each checker that ran said of one project; at least one ran. */
export type Reports =
  | { readonly tsc: Checked; readonly tsrs?: Checked | undefined }
  | { readonly tsc?: undefined; readonly tsrs: Checked };

const linesOf = (found: ReadonlyMap<string, readonly string[]>) =>
  [...found.values()].flat().join("\n");

const sameKeys = (
  one: ReadonlyMap<string, unknown>,
  other: ReadonlyMap<string, unknown>
) => one.size === other.size && [...one.keys()].every((key) => other.has(key));

/** The exit codes a checker ends with when it ran to its end: clean, or diagnostics reported. */
const FINISHED = new Set([0, 1, 2]);

/** The problem when a checker failed naming no diagnostic, or stopped before its end. */
const unfinished = (
  name: string,
  checker: "tsc" | "tsrs",
  { exitCode, output }: Checked
): string[] => {
  const { effect, plain } = diagnosticsOf(output);
  // Effect's are read from tsrs alone, so from tsc they would explain a failure nobody is told of.
  const said = plain.size > 0 || (checker === "tsrs" && effect.size > 0);
  if (exitCode === 0 || (said && FINISHED.has(exitCode))) {
    return [];
  }
  const missing = said
    ? "so it may not have reported everything"
    : "without a diagnostic, so what it would have found is unknown";
  return [
    `${name}: ${checker} exited ${exitCode} ${missing}.\n${shown(output)}`,
  ];
};

/** TypeScript's own errors: once when the checkers that ran agree, both reports when they do not. */
const typeScriptFailures = (name: string, { tsc, tsrs }: Reports): string[] => {
  const ours = tsc && diagnosticsOf(tsc.output).plain;
  const theirs = tsrs && diagnosticsOf(tsrs.output).plain;
  if (ours && theirs && !sameKeys(ours, theirs)) {
    return [
      `${name}: tsc and tsrs disagree on TypeScript's own diagnostics. Fix what either reports; where one of them is wrong, report it to tsrs or @effect/tsgo.\n--- tsc\n${shown(linesOf(ours))}\n--- tsrs\n${shown(linesOf(theirs))}`,
    ];
  }
  const found = ours ?? theirs;
  return found === undefined || found.size === 0
    ? []
    : [`${name}: ${ours ? "tsc" : "tsrs"} fails.\n${linesOf(found)}`];
};

/**
 * One project's failures: TypeScript's errors, a disagreement between the two checkers on them,
 * Effect's diagnostics (tsrs reports them), and a checker that failed without saying why or stopped early.
 */
export const projectFailures = (
  name: string,
  reports: Reports
): readonly string[] => {
  const { tsc, tsrs } = reports;
  const effect = tsrs ? linesOf(diagnosticsOf(tsrs.output).effect) : "";
  return [
    ...typeScriptFailures(name, reports),
    ...(effect === ""
      ? []
      : [
          `${name}: Effect's diagnostics (tsrs). Fix them, or keep one on purpose as AGENTS.md says.\n${effect}`,
        ]),
    ...(tsc ? unfinished(name, "tsc", tsc) : []),
    ...(tsrs ? unfinished(name, "tsrs", tsrs) : []),
  ];
};

/** Asks for tsc beside tsrs off CI too. */
export const WITH_TSC = "--tsc";

/**
 * Whether tsc runs: on CI, where it is the gate; when asked for; and where there is no tsrs, so
 * that something checks.
 */
export const runsTsc = (run: {
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly tsrs: boolean;
}): boolean =>
  !run.tsrs || run.env.CI !== undefined || run.args.includes(WITH_TSC);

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
export const foldersOf = (args: readonly string[]): string[] => {
  const given = args.filter((arg) => arg !== ALL && arg !== WITH_TSC);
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

/** What a clean run may say it checked. */
export const passed = (ran: {
  readonly tsc: boolean;
  readonly tsrs: boolean;
}) => {
  if (!ran.tsrs) {
    return "tsc passes";
  }
  const effect = "Effect's diagnostics are clean";
  return ran.tsc
    ? `tsc passes, tsrs agrees, and ${effect}`
    : `tsrs passes, and ${effect}; CI runs tsc beside it`;
};

const main = async () => {
  const unreadable: string[] = [];
  const args = process.argv.slice(2);
  const folders = foldersOf(args);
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
    // Nothing is worth running: without tsrs, Effect's diagnostics would go unchecked.
    console.error([...unreadable, broken].join("\n\n"));
    process.exitCode = 1;
    return;
  }
  const runTsrs = skip === undefined;
  const runTsc = runsTsc({ args, env: process.env, tsrs: runTsrs });
  const tsrsRun = runTsrs ? tsrsCommand() : [];
  const started = performance.now();
  const findings = await pooled(
    projects.map(({ dir, tsconfig }) => async () => {
      const cwd = path.join(root, dir);
      const flags = ["--noEmit", "--pretty", "false", "-p", tsconfig];
      const name = path.join(dir, tsconfig);
      const tsc = async () =>
        await check([process.execPath, TSC, ...flags], cwd);
      if (!runTsrs) {
        return projectFailures(name, { tsc: await tsc() });
      }
      const [tsrs, beside] = await Promise.all([
        check([...tsrsRun, ...flags], cwd),
        runTsc ? tsc() : undefined,
      ]);
      return projectFailures(
        name,
        beside === undefined ? { tsrs } : { tsc: beside, tsrs }
      );
    }),
    projectsAtOnce(runTsrs && runTsc ? 2 : 1)
  );
  const canaries = runTsrs
    ? await pooled(
        CANARIES.map(
          ({ dir, tsconfig }) =>
            async () =>
              canaryProblem(
                path.join(dir, tsconfig),
                await check(
                  [...tsrsRun, "--noEmit", "--pretty", "false", "-p", tsconfig],
                  path.join(root, dir)
                )
              )
        ),
        projectsAtOnce(1)
      )
    : [];
  const all = [...unreadable, ...canaries.flat(), ...findings.flat()];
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
    `${projects.length} projects: ${passed({ tsc: runTsc, tsrs: runTsrs })} (${seconds} s).`
  );
};

if (import.meta.main) {
  await main();
}
