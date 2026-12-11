// The Effect map: every module of every Effect package placed on a matrix row or marked as
// running in one process, and the matrix in docs/effect-on-iii.md written from scripts/effect-map.
// The check keeps a version bump from adding a module nobody looked at, and keeps the document
// from drifting from the data.
//   pnpm effect-map                       write the matrix and its counts into the document
//   pnpm effect-map --check               exit 1 with each problem and its fix (CI; no network)
//   pnpm effect-map --registry            compare packages.ts with what npm publishes on the line
//   pnpm effect-map --registry --write    and update the packages the workspace does not install
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { AREAS } from "./effect-map/areas.ts";
import { mapProblems } from "./effect-map/check.ts";
import { installedPackages } from "./effect-map/installed.ts";
import { PLACEMENTS } from "./effect-map/modules.ts";
import { PACKAGES } from "./effect-map/packages.ts";
import {
  lineOf,
  packagesSource,
  publishedPackages,
  registryReport,
  updatedPackages,
} from "./effect-map/registry.ts";
import { blocks, splice } from "./effect-map/render.ts";
import type { MapData } from "./effect-map/render.ts";
import {
  FIX,
  lockfileProblems,
  repositoryVersion,
  strayPins,
} from "./effect-version.ts";

const root = path.resolve(import.meta.dirname, "..");
const DOCUMENT = path.join(root, "docs", "effect-on-iii.md");
const PACKAGES_FILE = path.join(root, "scripts", "effect-map", "packages.ts");
const data: MapData = {
  areas: AREAS,
  packages: PACKAGES,
  placements: PLACEMENTS,
};

// Typed on the name, so a call narrows what follows it.
const fail: (problems: readonly string[]) => never = (problems) => {
  for (const problem of problems) {
    console.error(problem);
  }
  process.exit(1);
};

const writeFormatted = (file: string, text: string) => {
  writeFileSync(file, text);
  execFileSync("pnpm", ["exec", "oxfmt", file], {
    cwd: root,
    stdio: "inherit",
  });
};

const check = () => {
  const found = installedPackages(root);
  const version = repositoryVersion(root);
  const install = [
    ...strayPins(root).map(
      (pin) =>
        `${pin.file} pins ${pin.name} ${pin.version}; the repository is on ${version}. Fix: ${FIX}`
    ),
    ...lockfileProblems(root),
    ...found.problems,
  ];
  // The map is read from the install, so an install that cannot be read is the only problem.
  if (install.length > 0) {
    fail(install);
  }
  const problems = mapProblems(data, {
    document: readFileSync(DOCUMENT, "utf-8"),
    installed: found.installed,
    root,
  });
  if (problems.length > 0) {
    fail(problems);
  }
  console.log("The Effect map is honest.");
};

const registry = async (write: boolean) => {
  const { installed, problems } = installedPackages(root);
  const effect = installed.get("effect");
  if (effect === undefined) {
    fail([...problems, "effect is not installed. Fix: run pnpm install"]);
  }
  const line = lineOf(effect.version);
  const published = await publishedPackages(line, PACKAGES);
  const report = registryReport(PACKAGES, published, line);
  for (const each of report) {
    console.log(each);
  }
  console.log(
    `${published.size} Effect packages on npm at ${line}; ${report.length} differences from packages.ts.`
  );
  if (write) {
    const current = readFileSync(PACKAGES_FILE, "utf-8");
    writeFormatted(
      PACKAGES_FILE,
      packagesSource(current, updatedPackages(PACKAGES, published, installed))
    );
    console.log(
      "packages.ts updated for the packages not installed. Run pnpm check:effect, and place each new module in modules.ts."
    );
  }
};

const write = () => {
  const { problems, text } = splice(
    readFileSync(DOCUMENT, "utf-8"),
    blocks(data)
  );
  if (problems.length > 0) {
    fail(problems);
  }
  writeFormatted(DOCUMENT, text);
  console.log(
    `docs/effect-on-iii.md shows ${AREAS.length} areas and ${AREAS.flatMap((area) => area.rows).length} rows.`
  );
};

if (import.meta.main) {
  const flags = new Set(process.argv.slice(2));
  if (flags.has("--check")) {
    check();
  } else if (flags.has("--registry")) {
    await registry(flags.has("--write"));
  } else {
    write();
  }
}
