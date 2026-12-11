// What keeps the Effect map honest: every installed module is listed, every listed module is
// placed exactly once, every row's evidence exists, and the document shows what the data says.
// Each problem is one line that ends with its fix.
import { existsSync } from "node:fs";
import path from "node:path";

import { tablesEven } from "../readme.ts";
import type { Installed } from "./installed.ts";
import { blocks, hasStructured, splice } from "./render.ts";
import type { MapData } from "./render.ts";

export interface Environment {
  /** The repository root, which evidence paths are relative to. */
  readonly root: string;
  readonly installed: ReadonlyMap<string, Installed>;
  /** docs/effect-on-iii.md as it is now. */
  readonly document: string;
}

const packageProblems = (
  data: MapData,
  installed: ReadonlyMap<string, Installed>
): string[] =>
  [...installed].flatMap(([name, real]) => {
    const listed = data.packages[name];
    if (listed === undefined) {
      return [
        `${name} ${real.version} is installed and not in packages.ts. Fix: add it with its ${real.modules.length} modules, then place each in modules.ts`,
      ];
    }
    const own = new Set(listed.modules);
    // The package's root entry is a module only where packages.ts lists it.
    const actual = new Set([...real.modules, ...(own.has(name) ? [name] : [])]);
    return [
      ...(listed.version === real.version
        ? []
        : [
            `${name} is ${real.version} installed and ${listed.version} in packages.ts. Fix: set its version to ${real.version}`,
          ]),
      ...(listed.installed
        ? []
        : [
            `${name} is installed and packages.ts says it is not. Fix: set installed: true`,
          ]),
      ...[...actual]
        .filter((module) => !own.has(module))
        .map(
          (module) =>
            `${module} is new in ${name} ${real.version}. Fix: add it to packages.ts and place it in modules.ts`
        ),
      ...[...own]
        .filter((module) => !actual.has(module))
        .map(
          (module) =>
            `${module} is in packages.ts and not in ${name} ${real.version}. Fix: remove it from packages.ts and modules.ts`
        ),
    ];
  });

const listedNotInstalled = (
  data: MapData,
  installed: ReadonlyMap<string, Installed>
): string[] =>
  Object.entries(data.packages)
    .filter(([name, entry]) => entry.installed && !installed.has(name))
    .map(
      ([name]) =>
        `${name} is installed: true in packages.ts and the workspace does not install it. Fix: set installed: false, or add it to a package and run pnpm install`
    );

const placementProblems = (data: MapData): string[] => {
  const rowIds = new Set(
    data.areas.flatMap((area) => area.rows.map((row) => row.id))
  );
  const listed = new Set(
    Object.values(data.packages).flatMap((entry) => entry.modules)
  );
  const where = new Map<string, string[]>();
  for (const placement of data.placements) {
    const label =
      "row" in placement ? `row ${placement.row}` : "in one process";
    for (const module of placement.modules) {
      where.set(module, [...(where.get(module) ?? []), label]);
    }
  }
  return [
    ...data.placements
      .filter((placement) => "row" in placement && !rowIds.has(placement.row))
      .map(
        (placement) =>
          `modules.ts places modules on row ${"row" in placement ? placement.row : ""}, which no area has. Fix: use a row id from rows/`
      ),
    ...[...where.keys()]
      .filter((module) => !listed.has(module))
      .map(
        (module) =>
          `modules.ts places ${module}, which no package in packages.ts has. Fix: correct the name or remove it`
      ),
    ...[...listed].flatMap((module) => {
      const at = where.get(module) ?? [];
      if (at.length === 0) {
        return [
          `${module} is in no placement. Fix: place it in modules.ts, on a row or in one process`,
        ];
      }
      return at.length > 1
        ? [
            `${module} is placed ${at.length} times (${at.join(", ")}). Fix: keep it in one placement`,
          ]
        : [];
    }),
  ];
};

/** Where an evidence path is: in the repository, or in an installed Effect package. */
const evidenceProblem = (
  file: string,
  environment: Environment,
  data: MapData
): string | undefined => {
  const inPackage = /^(?<name>effect|@effect\/[^/]+)\/src\/(?<rest>.+)$/u.exec(
    file
  )?.groups;
  if (inPackage !== undefined) {
    const name = inPackage.name ?? "";
    const real = environment.installed.get(name);
    if (real === undefined) {
      return name in data.packages
        ? undefined
        : `${name} is in no package of packages.ts`;
    }
    return existsSync(path.join(real.folder, "src", inPackage.rest ?? ""))
      ? undefined
      : `${name} ${real.version} has no src/${inPackage.rest}`;
  }
  return existsSync(path.join(environment.root, file))
    ? undefined
    : "it does not exist";
};

const rowProblems = (data: MapData, environment: Environment): string[] => {
  const seen = new Map<string, string>();
  return data.areas.flatMap((area) =>
    area.rows.flatMap((row) => {
      const { evidence } = row;
      const at = `row ${row.id} (${area.title})`;
      const before = seen.get(row.id);
      seen.set(row.id, area.title);
      const files = [
        ...(evidence.engine ?? []),
        ...(evidence.test ?? []),
        ...(evidence.source ?? []),
      ];
      return [
        ...(before === undefined
          ? []
          : [
              `${at}: the id is also used in ${before}. Fix: give one of them a new id`,
            ]),
        ...(hasStructured(evidence)
          ? []
          : [
              `${at} has no engine, test, source or unverified evidence. Fix: say how we know, or what was not checked`,
            ]),
        ...files.flatMap((file) => {
          const problem = evidenceProblem(file, environment, data);
          return problem === undefined
            ? []
            : [
                `${at} cites ${file}, and ${problem}. Fix: correct the path or drop it`,
              ];
        }),
      ];
    })
  );
};

const documentProblems = (data: MapData, document: string): string[] => {
  const { problems, text } = splice(document, blocks(data));
  return problems.length === 0 && tablesEven(text) !== tablesEven(document)
    ? [
        "docs/effect-on-iii.md's matrix differs from scripts/effect-map. Fix: run pnpm effect-map",
      ]
    : [...problems];
};

/** Everything wrong with the map, one line per problem; empty when it is honest. */
export const mapProblems = (
  data: MapData,
  environment: Environment
): string[] => [
  ...packageProblems(data, environment.installed),
  ...listedNotInstalled(data, environment.installed),
  ...placementProblems(data),
  ...rowProblems(data, environment),
  ...documentProblems(data, environment.document),
];
