// Fail when a worker departs from the shape docs/iii-way.md agrees on: iii's manifest, function,
// permission and skill conventions, and ours. The rules are in worker-shape.ts and worker-docs.ts.
//   pnpm check:worker            every folder in workers/
//   pnpm check:worker hello      one
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { registration } from "../packages/iii-effect/src/contract.ts";
import { configChangeId, uiContentId } from "../packages/iii-effect/src/ids.ts";
import { viewReaderId } from "../packages/iii-effect/src/view-spec.ts";
import { tsFiles } from "./contract-imports.ts";
import { lintDirectiveProblems } from "./lint-directives.ts";
import { readBaseline } from "./on-behalf-baseline.ts";
import {
  BASELINE_FILE,
  baselineProblems,
  goneWorkers,
  listedIn,
  sendsOrSpendsCount,
} from "./on-behalf-ratchet.ts";
import {
  onBehalfProblems,
  unmarkedWrites,
  webWriteProblems,
} from "./on-behalf.ts";
import { importsOf } from "./source-tree.ts";
import { LAYER_NOUNS, STOCK } from "./templates.ts";
import {
  actsFor,
  definedOutside,
  isInternal,
  namedContracts,
} from "./worker-contracts.ts";
import { readmeProblems, skillProblems, unknownIds } from "./worker-docs.ts";
import {
  engineRange,
  functionProblems,
  isRecord,
  manifestProblems,
  permissionProblems,
  text,
} from "./worker-shape.ts";
import type { Registered } from "./worker-shape.ts";
import { uiProblems } from "./worker-ui.ts";

const root = path.resolve(import.meta.dirname, "..");
const readJson = (file: string): Record<string, unknown> => {
  const value: unknown = JSON.parse(readFileSync(file, "utf-8"));
  return isRecord(value) ? value : {};
};
const rootPackage = readJson(path.join(root, "package.json"));
const sdk = text(
  isRecord(rootPackage.devDependencies)
    ? rootPackage.devDependencies["iii-sdk"]
    : undefined
);

const REQUIRED = [
  "iii.worker.yaml",
  "README.md",
  "package.json",
  "skills/SKILL.md",
  "iii-permissions.yaml",
  "src/contracts.ts",
  "src/index.ts",
];

// The writes that said nothing of whom they act for before every write had to.
const baseline = readBaseline();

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

/**
 * A package's `testing` entry is a stand-in for tests (AGENTS.md): a worker's own code never
 * imports one, except its own testing entry (src/testing.ts and what it alone uses).
 */
const standInImports = (dir: string): string[] =>
  tsFiles(path.join(dir, "src"))
    .filter(
      (file) =>
        !/^src[/\\]testing(?:\.ts$|[/\\])/u.test(path.relative(dir, file))
    )
    .flatMap((file) =>
      importsOf(readFileSync(file, "utf-8"), file)
        .flatMap((i) => (i.dynamic || i.typeOnly ? [] : [i.specifier]))
        .filter(
          (spec) => !spec.startsWith(".") && /\/testing(?:\/|$)/u.test(spec)
        )
        .map(
          (spec) =>
            `${path.relative(dir, file)} imports ${spec}, a stand-in for tests. Fix: import it only from tests/`
        )
    );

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

  const named = await namedContracts(dir);
  const specs = named.map(({ spec }) => spec);
  // What acts in a person's name keeps to person-approval: the contract's mark against the source.
  const acts = named.map(actsFor);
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
      appOnly:
        spec.visibility !== undefined && !spec.visibility.includes("model"),
      callers: spec.callers,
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
  const readme = read("README.md");
  const skill = read("skills/SKILL.md");
  return [
    ...naming,
    ...manifestProblems(read("iii.worker.yaml"), pkg, engineRange(sdk)),
    ...functionProblems(registered, prefixes),
    ...onBehalfProblems(acts, source),
    // A contract defined elsewhere and served would escape every on-behalf rule.
    ...definedOutside(
      tsFiles(path.join(dir, "src")).map((file) => ({
        file: path.relative(dir, file),
        source: readFileSync(file, "utf-8"),
      })),
      name,
      new Set(known.map((fn) => fn.id))
    ),
    ...baselineProblems(unmarkedWrites(acts), listedIn(baseline, folder)),
    ...webWriteProblems(
      acts,
      tsFiles(path.join(dir, "src")).map((file) => ({
        path: path.relative(dir, file),
        text: readFileSync(file, "utf-8"),
      }))
    ),
    ...standInImports(dir),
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
// Across the repository, not one worker: lint directives a formatter may have pushed down, and
// baseline entries for workers that are gone.
const problems = [
  ...results.flat(),
  ...(given.length > 0
    ? []
    : [...lintDirectiveProblems(root), ...goneWorkers(baseline, folders)]),
];
// On every run: the writes on main that reach another person or spend money and still say nothing
// of it, which run on a plain guard until their workers mark them.
console.log(
  `${sendsOrSpendsCount(baseline)} unmarked writes send to another person or spend money: ${BASELINE_FILE}, sendsOrSpends.`
);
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
