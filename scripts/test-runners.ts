// Which runner runs each test file, so none is left out and none runs twice. Each package's `test`
// script names its runner (a script it runs with `pnpm <name>` counts as part of it): Vitest, on
// the root's vitest.config.ts (`--config`) or on a config of the package's own, or `node --test`
// with its globs. A test file (`*.test.ts`, `.tsx`, `.mts`, …) belongs to the nearest folder above
// it with a package.json.
// Every test here runs on Vitest, so node:test stays gone: no file imports it and no test script
// runs `node --test`.
//   pnpm check:runners     fail when a test file is run by no runner or by two, when a file
//                          imports node:test, or when a test script runs node --test; print the
//                          files per runner
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { Schema } from "effect";

import config from "../vitest.config.ts";
import { importsOf } from "./source-tree.ts";

const root = path.resolve(import.meta.dirname, "..");
const SKIP = new Set(["node_modules", "dist", ".git", ".iii"]);
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/u;
const SOURCE = /\.[cm]?[jt]sx?$/u;
// Vitest's own default `include`, for a package that runs it on a config of its own.
const VITEST_DEFAULT = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;
const NODE_TEST = /node(?: --import \S+)* --test(?<globs>(?: "[^"]+")+)/gu;
const GLOB = /"(?<glob>[^"]+)"/gu;
const RUNS_SCRIPT = /\bpnpm (?:run )?(?<name>[\w:-]+)/gu;
const HEAVY_SLOT = /\bscripts\/heavy-slot\.ts (?<name>[\w:-]+)/gu;
const RUN_VITEST = /\bvitest run(?: --config (?<config>[\w./-]+))?/gu;
const VITEST = new Set(["vitest", "@effect/vitest"]);

const Manifest = Schema.fromJsonString(
  Schema.Struct({
    scripts: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  })
);

/** A package's scripts by name, empty when it has none. */
export const scriptsOf = (folder: string): Readonly<Record<string, string>> => {
  const manifest = path.join(root, folder, "package.json");
  if (!existsSync(manifest)) {
    return {};
  }
  return (
    Schema.decodeUnknownSync(Manifest)(readFileSync(manifest, "utf-8"))
      .scripts ?? {}
  );
};

/** The `test` script with every script of the package it runs by name, however deep. */
export const testCommand = (folder: string): string => {
  const scripts = scriptsOf(folder);
  const expand = (name: string, seen: ReadonlySet<string>): string[] => {
    const command = scripts[name] ?? "";
    const next = new Set([...seen, name]);
    const named = [
      ...command.matchAll(RUNS_SCRIPT),
      ...command.matchAll(HEAVY_SLOT),
    ].flatMap((match) => {
      const inner = match.groups?.name ?? "";
      return next.has(inner) ? [] : expand(inner, next);
    });
    return [command, ...named];
  };
  return expand("test", new Set()).join(" && ");
};

export interface Runners {
  readonly vitest: readonly {
    readonly name: string;
    readonly include: readonly string[] | undefined;
  }[];
  /** The globs `node --test` is given. */
  readonly node: readonly string[];
}

export const runnersOf = (command: string, folder?: string): Runners => {
  const node = [...command.matchAll(NODE_TEST)].flatMap((match) =>
    [...(match.groups?.globs ?? "").matchAll(GLOB)].map(
      (glob) => glob.groups?.glob ?? ""
    )
  );
  const vitest = [...command.matchAll(RUN_VITEST)].map((match) => {
    const file = match.groups?.config;
    if (
      file === "../../vitest.config.ts" ||
      (file === "vitest.config.ts" && (folder ?? "") === "")
    ) {
      return { include: config.test?.include, name: "vitest" };
    }
    return {
      include: folder === undefined ? undefined : ownIncludeOf(folder, file),
      name: file === undefined ? "vitest" : `vitest (${file})`,
    };
  });
  return { node, vitest };
};

/** Which runners take a file, by its path inside its package. */
export const runnersFor = (runners: Runners, file: string): string[] => {
  const taken: string[] = [];
  for (const { include, name } of runners.vitest) {
    if (
      include === undefined
        ? VITEST_DEFAULT.test(file)
        : include.some((glob) => path.matchesGlob(file, glob))
    ) {
      taken.push(name);
    }
  }
  if (runners.node.some((glob) => path.matchesGlob(file, glob))) {
    taken.push("node --test");
  }
  return taken;
};

/** The test modules a file imports, read from its syntax tree: `node:test`, `vitest`. */
export const testImportsOf = (text: string, file: string): Set<string> =>
  new Set(
    importsOf(text, file).flatMap((each) => {
      if (each.dynamic) {
        return [];
      }
      if (each.specifier === "node:test") {
        return ["node:test"];
      }
      return VITEST.has(each.specifier) ? ["vitest"] : [];
    })
  );

const INCLUDE = /\binclude:\s*\[(?<globs>[^\]]*)\]/gu;
const QUOTED = /["'](?<glob>[^"']+)["']/gu;

/**
 * The globs a package's own vitest.config names under `include` (every project's, read from its
 * text: the package may install on its own, so its config is not imported here), or undefined.
 */
export const ownIncludeOf = (
  folder: string,
  explicit?: string
): string[] | undefined => {
  for (const name of explicit === undefined
    ? ["vitest.config.ts", "vitest.config.mts", "vitest.config.js"]
    : [explicit]) {
    const file = path.join(root, folder, name);
    if (existsSync(file)) {
      const globs = [...readFileSync(file, "utf-8").matchAll(INCLUDE)].flatMap(
        (match) =>
          [...(match.groups?.globs ?? "").matchAll(QUOTED)].map(
            (quoted) => quoted.groups?.glob ?? ""
          )
      );
      return globs.length > 0 ? globs : undefined;
    }
  }
  return explicit === undefined ? undefined : [];
};

interface Files {
  /** Its test files, by the name pattern. */
  readonly tests: string[];
  /** Every TypeScript and JavaScript file of it, tests and helpers alike. */
  readonly sources: string[];
}

/** Every package folder (a folder with a package.json), and its files. */
const packages = (
  folder: string,
  found = new Map<string, Files>()
): Map<string, Files> => {
  const files: Files = { sources: [], tests: [] };
  found.set(folder, files);
  const walk = (at: string) => {
    for (const entry of readdirSync(path.join(root, at), {
      withFileTypes: true,
    })) {
      const relative = at === "" ? entry.name : `${at}/${entry.name}`;
      if (entry.isDirectory() && !SKIP.has(entry.name)) {
        if (existsSync(path.join(root, relative, "package.json"))) {
          packages(relative, found);
        } else {
          walk(relative);
        }
      } else if (entry.isFile() && SOURCE.test(entry.name)) {
        files.sources.push(relative);
        if (TEST_FILE.test(entry.name)) {
          files.tests.push(relative);
        }
      }
    }
  };
  walk(folder);
  return found;
};

const importsIn = (file: string) =>
  testImportsOf(readFileSync(path.join(root, file), "utf-8"), file);

/** What is wrong with one test file, given the runners that take it. */
const problemOf = (
  file: string,
  folder: string,
  taken: readonly string[]
): string | undefined => {
  if (taken.length === 0) {
    return `${file}: no runner takes it; the test script of ${folder || "the root"} does not reach it`;
  }
  if (taken.length > 1) {
    return `${file}: run twice, by ${taken.join(" and ")}`;
  }
  if (taken[0] === "node --test" && importsIn(file).has("vitest")) {
    return `${file}: runs under node --test and imports Vitest`;
  }
  return undefined;
};

const main = () => {
  const problems: string[] = [];
  const counts = new Map<string, number>();
  for (const [folder, files] of packages("")) {
    const runners = runnersOf(testCommand(folder), folder);
    for (const file of files.tests) {
      const inside = folder === "" ? file : path.posix.relative(folder, file);
      const taken = runnersFor(runners, inside);
      const problem = problemOf(file, folder, taken);
      if (problem !== undefined) {
        problems.push(problem);
      }
      for (const runner of taken) {
        counts.set(runner, (counts.get(runner) ?? 0) + 1);
      }
    }
    // A node:test test under Vitest (a helper a test imports, too) runs inside Vitest's process,
    // and its failure does not fail the run; and node:test is gone, so none is anywhere.
    for (const file of files.sources) {
      if (importsIn(file).has("node:test")) {
        problems.push(
          `${file}: imports node:test; node scripts/to-vitest.ts ${folder || "."} moves it to Vitest`
        );
      }
    }
    if (runners.node.length > 0) {
      problems.push(
        `${folder || "the root"}/package.json: its test script runs node --test; node scripts/to-vitest.ts ${folder || "."} moves it to Vitest`
      );
    }
  }
  console.log(
    [...counts]
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([runner, count]) => `${runner}: ${count} test files`)
      .join("\n")
  );
  if (problems.length > 0) {
    console.error(`\n${problems.join("\n")}`);
    process.exit(1);
  }
};

if (import.meta.main) {
  main();
}
