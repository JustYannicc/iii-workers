// Fail when a worker departs from the shape docs/iii-way.md agrees on: iii's manifest, function,
// permission and skill conventions, and ours. The rules are in worker-shape.ts and worker-docs.ts.
//   pnpm check:worker            every folder in workers/
//   pnpm check:worker hello      one
import { execFileSync } from "node:child_process";
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { parse as parseJsonc } from "jsonc-parser";
import type { ParseError } from "jsonc-parser";

import {
  jsonFormat,
  registration,
} from "../packages/iii-effect/src/contract.ts";
import type { AnySpec } from "../packages/iii-effect/src/contract.ts";
import { configChangeId, uiContentId } from "../packages/iii-effect/src/ids.ts";
import { viewReaderId } from "../packages/iii-effect/src/view-spec.ts";
import { tsFiles } from "./contract-imports.ts";
import { lintDirectiveProblems } from "./lint-directives.ts";
import { onBehalfProblems } from "./on-behalf.ts";
import { LAYER_NOUNS, STOCK } from "./templates.ts";
import { readmeProblems, skillProblems, unknownIds } from "./worker-docs.ts";
import {
  engineRange,
  functionProblems,
  isRecord,
  manifestProblems,
  permissionProblems,
  projectsOf,
  readJson,
  text,
  tsconfigChain,
  tsconfigProblems,
  unnamedProjects,
} from "./worker-shape.ts";
import type { LoadedTsconfig, Registered } from "./worker-shape.ts";
import { uiProblems } from "./worker-ui.ts";

const root = path.resolve(import.meta.dirname, "..");
const realRoot = realpathSync(root);
const rootPackage = readJson(path.join(root, "package.json"));
const sdk = text(
  isRecord(rootPackage.devDependencies)
    ? rootPackage.devDependencies["iii-sdk"]
    : undefined
);

/** Folders a worker's projects never live in; `node_modules` holds links into other packages. */
const SKIPPED = new Set(["node_modules", "build", "dist"]);

/**
 * The `tsconfig.json` files in the worker's folders, at any depth (a page's `ui/`), as worker
 * paths. A link is not followed, so another package's files never count.
 */
const nestedProjects = (dir: string, at = dir): string[] =>
  readdirSync(at, { withFileTypes: true }).flatMap((entry) => {
    if (
      !entry.isDirectory() ||
      SKIPPED.has(entry.name) ||
      entry.name.startsWith(".")
    ) {
      return [];
    }
    const folder = path.join(at, entry.name);
    const project = path.join(folder, "tsconfig.json");
    return [
      ...(existsSync(project)
        ? [path.relative(dir, project).replaceAll(path.sep, "/")]
        : []),
      ...nestedProjects(dir, folder),
    ];
  });

/** The file a tsconfig path names: itself, or with `.json`. */
const tsconfigAt = (candidate: string) =>
  [candidate, `${candidate}.json`].find(
    (file) => existsSync(file) && statSync(file).isFile()
  );

/** A package's tsconfig: its `tsconfig` field for a bare name, else what Node resolves. */
const packageTsconfig = (dir: string, entry: string): string | undefined => {
  const require = createRequire(path.join(dir, "tsconfig.json"));
  const bare = /^(?:@[^/]+\/)?[^/@]+$/u.test(entry);
  try {
    if (bare) {
      const manifest = require.resolve(`${entry}/package.json`);
      const field = text(readJson(manifest).tsconfig);
      return tsconfigAt(
        path.join(
          path.dirname(manifest),
          field === "" ? "tsconfig.json" : field
        )
      );
    }
    // Node's resolver, as TypeScript's, follows the package's `exports`.
    return require.resolve(entry);
  } catch {
    return undefined;
  }
};

/** A file `entry` names from `dir`, as TypeScript finds an `extends`, at its real path. */
const resolveExtends = (dir: string, entry: string): string | undefined => {
  const file =
    entry.startsWith(".") || path.isAbsolute(entry)
      ? tsconfigAt(path.resolve(dir, entry))
      : packageTsconfig(dir, entry);
  return file === undefined ? undefined : realpathSync(file);
};

const fromRoot = (file: string) => path.relative(realRoot, file);

/** A tsconfig, read as TypeScript reads one: JSON with comments and trailing commas. */
const loadTsconfig = (file: string): LoadedTsconfig | undefined => {
  if (!existsSync(file)) {
    return undefined;
  }
  const errors: ParseError[] = [];
  const value: unknown = parseJsonc(readFileSync(file, "utf-8"), errors, {
    allowTrailingComma: true,
  });
  if (errors.length > 0 || !isRecord(value)) {
    return undefined;
  }
  const entries: unknown[] = Array.isArray(value.extends)
    ? value.extends
    : [value.extends];
  const named = entries.filter(
    (entry): entry is string => typeof entry === "string"
  );
  const resolved = named.map((entry) => ({
    entry,
    file: resolveExtends(path.dirname(file), entry),
  }));
  return {
    extends: resolved.flatMap(({ file: parent }) => parent ?? []),
    unresolved: resolved
      .filter(({ file: parent }) => parent === undefined)
      .map(({ entry }) => `${entry} (from ${fromRoot(file)})`),
    setsPlugins:
      isRecord(value.compilerOptions) && "plugins" in value.compilerOptions,
  };
};

/** One of the worker's projects, its chain given as paths from the repository's root. */
const chainOf = (dir: string, project: string) => {
  const chain = tsconfigChain(
    path.join(realpathSync(dir), project),
    loadTsconfig
  );
  return chain === undefined
    ? undefined
    : {
        pluginsFrom:
          chain.pluginsFrom === undefined
            ? undefined
            : fromRoot(chain.pluginsFrom),
        reaches: new Set([...chain.reaches].map(fromRoot)),
        unresolved: chain.unresolved,
      };
};

const REQUIRED = [
  "iii.worker.yaml",
  "README.md",
  "package.json",
  "skills/SKILL.md",
  "iii-permissions.yaml",
  "src/contracts.ts",
  "src/index.ts",
  "tsconfig.json",
];

/** A contract as `defineFunction` returns it. */
const isSpec = (value: unknown): value is AnySpec =>
  isRecord(value) &&
  typeof value.id === "string" &&
  typeof value.description === "string" &&
  "input" in value &&
  "output" in value &&
  "json" in value;

const isInternal = (where: unknown) =>
  isRecord(where) &&
  Object.entries(where).some(
    ([key, value]) => key === "internal" && value === true
  );

/** A function iii-effect registers for the worker rather than its contracts. */
const hook = (id: string): Registered => ({
  description: "registered by iii-effect",
  hidden: true,
  id,
  private: false,
  requestFormat: { type: "object" },
  responseFormat: { type: "object" },
});

/** Ids built from the worker's name in its source (`${options.name}::on-log`), served by hand. */
const builtIds = (folder: string, name: string): string[] =>
  tsFiles(folder).flatMap((file) =>
    [
      ...readFileSync(file, "utf-8").matchAll(
        /`\$\{[\w.]*name\}::(?<rest>[a-z0-9:-]+)`/gu
      ),
    ].map((match) => `${name}::${match.groups?.rest ?? ""}`)
  );

const missingFiles = (dir: string): string[] => {
  const missing = REQUIRED.filter((file) => !existsSync(path.join(dir, file)));
  const tests = path.join(dir, "tests");
  if (
    !existsSync(tests) ||
    !readdirSync(tests).some((file) => file.endsWith(".test.ts"))
  ) {
    missing.push("tests/*.test.ts");
  }
  return missing.map((file) =>
    file.startsWith("src/")
      ? `${file} is missing. Fix: this repository keeps contracts in src/contracts.ts and the worker in src/index.ts; copy workers/greeter's`
      : `${file} is missing. Fix: copy workers/greeter's and adapt it`
  );
};

const checkWorker = async (folder: string): Promise<string[]> => {
  const dir = path.join(root, "workers", folder);
  const missing = missingFiles(dir);
  if (missing.length > 0) {
    return missing;
  }
  const read = (file: string) => readFileSync(path.join(dir, file), "utf-8");
  const pkg = readJson(path.join(dir, "package.json"));
  const name = text(pkg.name);
  // The worker's name is its folder, so contracts and the hooks iii-effect builds share one prefix.
  const prefixes = [name];

  const contracts: unknown = await import(
    pathToFileURL(path.join(dir, "src/contracts.ts")).href
  );
  // Every contract the file defines is the worker's: other workers' contracts are imported where
  // they are called, never re-exported here.
  const named = Object.entries(isRecord(contracts) ? contracts : {}).flatMap(
    ([exported, value]) => (isSpec(value) ? [{ exported, spec: value }] : [])
  );
  const specs = named.map(({ spec }) => spec);
  // What acts in a person's name keeps to person-approval: the contract's mark against the source.
  const actsFor = named.map(({ exported, spec }) => ({
    errors:
      spec.error === undefined ? "" : JSON.stringify(jsonFormat(spec.error)),
    describes: spec.approvalDescribe !== undefined,
    id: spec.id,
    name: exported,
    onBehalf: spec.onBehalf,
  }));
  const source = tsFiles(path.join(dir, "src"))
    .filter((file) => !file.endsWith(`${path.sep}contracts.ts`))
    .map((file) => readFileSync(file, "utf-8"))
    .join("\n");
  const registered = specs.map((spec): Registered => {
    // The same registration iii-effect sends, so the formats are the ones the engine sees.
    const form = registration(spec);
    return {
      description: text(form.description),
      hidden: isInternal(spec) || isInternal(form.metadata),
      id: spec.id,
      private: spec.private,
      requestFormat: form.request_format,
      responseFormat: form.response_format,
    };
  });
  const reloadHook = existsSync(path.join(dir, "src/settings.ts"))
    ? configChangeId(name)
    : undefined;
  const hooks = [
    ...(reloadHook === undefined ? [] : [reloadHook]),
    ...(specs.some((spec) => spec.view !== undefined)
      ? [viewReaderId(name)]
      : []),
    // consolePage serves a ui/ page through it.
    ...(existsSync(path.join(dir, "ui")) ? [uiContentId(name)] : []),
    ...builtIds(path.join(dir, "src"), name),
  ].filter((id) => !registered.some((fn) => fn.id === id));
  const known = [...registered, ...[...new Set(hooks)].map(hook)];
  const naming = [
    ...(name === folder
      ? []
      : [
          `its package is named ${name}, its folder ${folder}. Fix: name the package after its folder; an old signalbox-<name> is renamed by node scripts/rename-plain.ts`,
        ]),
    ...(LAYER_NOUNS.includes(name)
      ? [
          `${name} is a bare noun kept for a layer over many vendors. Fix: name a vendor's product <vendor>-<product> (google-${name}); a brand of its own (gmail, jira) stays`,
        ]
      : []),
    ...(STOCK.includes(name)
      ? [
          `${name} is one of iii's own workers; an engine runs one worker per name. Fix: another plain word for what it does`,
        ]
      : []),
  ];
  const projects = projectsOf(
    text(isRecord(pkg.scripts) ? pkg.scripts.typecheck : undefined)
  ) ?? ["tsconfig.json"];
  const readme = read("README.md");
  const skill = read("skills/SKILL.md");
  return [
    ...naming,
    ...manifestProblems(read("iii.worker.yaml"), pkg, engineRange(sdk)),
    ...projects.flatMap((project) =>
      tsconfigProblems(project, chainOf(dir, project), {
        base: "tsconfig.base.json",
        effect: "tsconfig.effect.json",
      })
    ),
    ...unnamedProjects(nestedProjects(dir), projects),
    ...functionProblems(registered, prefixes),
    ...onBehalfProblems(actsFor, source),
    ...permissionProblems(read("iii-permissions.yaml"), known, reloadHook),
    ...skillProblems(skill, name, registered),
    ...readmeProblems(readme, name),
    ...unknownIds("README.md", readme, prefixes, known),
    ...unknownIds("skills/SKILL.md", skill, prefixes, known),
    ...(await uiProblems(dir)),
  ];
};

// A folder name, or its path (`workers/notes`, `workers/notes/`).
const given = process.argv
  .slice(2)
  .map((arg) => arg.replace(/^(?:\.\/)?workers\//u, "").replace(/\/$/u, ""));
// Folders git tracks, and new ones with a manifest: a folder left with only ignored files
// (node_modules) is no worker.
const tracked = execFileSync("git", ["ls-files", "workers"], {
  cwd: root,
  encoding: "utf-8",
})
  .split("\n")
  .map((file) => file.split("/")[1] ?? "");
const added = readdirSync(path.join(root, "workers"), { withFileTypes: true })
  .filter(
    (entry) =>
      entry.isDirectory() &&
      existsSync(path.join(root, "workers", entry.name, "package.json"))
  )
  .map((entry) => entry.name);
const folders =
  given.length > 0
    ? given
    : [...new Set([...tracked, ...added])].filter((folder) => folder !== "");
const results = await Promise.all(
  folders.map(async (folder) => {
    const found = await checkWorker(folder);
    return found.map((problem) => `workers/${folder}: ${problem}`);
  })
);
// Across the repository, not one worker: lint directives a formatter may have pushed down.
const problems = [
  ...results.flat(),
  ...(given.length > 0 ? [] : lintDirectiveProblems(root)),
];
for (const problem of problems) {
  console.error(problem);
}
if (problems.length > 0) {
  console.error(
    `\n${problems.length} problem${problems.length === 1 ? "" : "s"}. docs/iii-way.md says why each rule is there.`
  );
  process.exit(1);
}
console.log(
  folders.length === 1
    ? `${folders[0]} keeps the agreed shape.`
    : `${folders.length} workers keep the agreed shape.`
);
