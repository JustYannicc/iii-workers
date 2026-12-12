// The Effect map's check, renderer and document splice, on fixtures alone: a fake workspace in a
// temporary folder, and areas, placements and packages written here, so edits to the live data
// cannot break it.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { mapProblems } from "./effect-map/check.ts";
import {
  installedPackages,
  lockedVersions,
  modulesOf,
} from "./effect-map/installed.ts";
import {
  packagesSource,
  registryReport,
  tarballModules,
  updatedPackages,
  versionOnLine,
} from "./effect-map/registry.ts";
import {
  blocks,
  END,
  marker,
  renderArea,
  renderCounts,
  renderEvidence,
  splice,
} from "./effect-map/render.ts";
import type { MapData } from "./effect-map/render.ts";
import type { Area, Row } from "./effect-map/types.ts";
import { tarball } from "./tarball.ts";

const scratch = mkdtempSync(path.join(tmpdir(), "effect-map-test-"));
after(() => {
  rmSync(scratch, { force: true, recursive: true });
});

const put = (file: string, body = "") => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, body);
};

/** A workspace whose lockfile resolves `effect@9.1.0`, with `dist/` and `src/` files. */
const workspace = (name: string, dist: readonly string[]) => {
  const root = path.join(scratch, name);
  put(
    path.join(root, "pnpm-lock.yaml"),
    "lockfileVersion: '9.0'\n\npackages:\n\n  effect@9.1.0:\n    resolution: {}\n\nsnapshots:\n\n  effect@9.1.0: {}\n"
  );
  const folder = path.join(
    root,
    "node_modules/.pnpm/effect@9.1.0/node_modules/effect"
  );
  for (const file of dist) {
    put(path.join(folder, file));
  }
  put(path.join(folder, "src/Effect.ts"));
  put(path.join(root, "packages/iii-effect-adapters/tests/lock.test.ts"));
  return root;
};

const DIST = [
  "dist/index.d.ts",
  "dist/Effect.d.ts",
  "dist/Effect.js",
  "dist/http/HttpClient.d.ts",
  "dist/http/index.d.ts",
  "dist/internal/effect.d.ts",
  "dist/http/internal/client.d.ts",
];

const row = (id: string, overrides: Partial<Row> = {}): Row => ({
  adapter: "none",
  backedBy: "nothing: in-process",
  capability: `\`${id}\``,
  evidence: { test: ["packages/iii-effect-adapters/tests/lock.test.ts"] },
  id,
  onIii: "In one process.",
  status: "works",
  ...overrides,
});

const area = (title: string, rows: readonly Row[]): Area => ({ rows, title });

const documentFor = (data: MapData) =>
  splice(
    [
      "# Doc",
      "",
      marker("counts"),
      END,
      "",
      ...data.areas.flatMap((each) => [
        `### ${each.title}`,
        marker(each.title),
        END,
        "",
      ]),
      "Prose stays.",
    ].join("\n"),
    blocks(data)
  ).text;

const EFFECT = {
  installed: true,
  modules: ["effect/Effect", "effect/http/HttpClient"],
  version: "9.1.0",
};
const CORE = area("Core", [row("effect-core")]);
const HTTP = area("HTTP", [row("http-client", { status: "adapter" })]);

const honest = (): MapData => ({
  areas: [CORE, HTTP],
  packages: {
    "@effect/sql-pg": {
      installed: false,
      modules: ["@effect/sql-pg/PgClient"],
      version: "9.1.0",
    },
    effect: EFFECT,
  },
  placements: [
    { modules: ["effect/Effect"], row: "effect-core" },
    { modules: ["effect/http/HttpClient"], row: "http-client" },
    { inProcess: "A driver.", modules: ["@effect/sql-pg/PgClient"] },
  ],
});

const problemsOf = (data: MapData, root = workspace("honest", DIST)) =>
  mapProblems(data, {
    document: documentFor(data),
    installed: installedPackages(root).installed,
    root,
  });

/** The one problem a change causes, compared with the honest data. */
const only = (problems: readonly string[], pattern: RegExp) => {
  assert.equal(problems.length, 1, problems.join("\n"));
  assert.match(problems[0] ?? "", pattern);
  assert.match(problems[0] ?? "", /Fix: /u);
};

await test("a module is a d.ts outside internal/, not an index, named as imported", () => {
  assert.deepEqual(modulesOf("effect", DIST), [
    "effect/Effect",
    "effect/http/HttpClient",
  ]);
});

await test("the lockfile's Effect packages and their versions", () => {
  const locked = lockedVersions(
    "  '@effect/platform-node@4.2.1':\n  '@effect/tsgo@0.76.2':\n  '@effect/tsgo-win32-x64@0.76.2':\n  effect@4.2.1:\n  '@effect/opentelemetry@4.2.1(@opentelemetry/api@1.10.0)(effect@4.2.1)':\n  effect@4.2.1: {}\n  yaml@2.9.1:\n"
  );
  assert.deepEqual(
    [...locked].map(([name, versions]) => [name, [...versions]]),
    [
      ["@effect/platform-node", ["4.2.1"]],
      ["effect", ["4.2.1"]],
    ]
  );
});

await test("honest data and its document pass", () => {
  assert.deepEqual(problemsOf(honest()), []);
});

await test("refuses a module the installed package has and PACKAGES does not", () => {
  const data = honest();
  only(
    problemsOf({
      ...data,
      packages: {
        ...data.packages,
        effect: {
          installed: true,
          modules: ["effect/Effect"],
          version: "9.1.0",
        },
      },
      placements: data.placements.filter(
        (each) => "inProcess" in each || each.row !== "http-client"
      ),
    }),
    /effect\/http\/HttpClient is new in effect 9\.1\.0.*place it in modules\.ts/u
  );
});

await test("refuses a module PACKAGES lists and the installed package lacks", () => {
  const root = workspace("gone", ["dist/Effect.d.ts"]);
  only(
    problemsOf(honest(), root),
    /effect\/http\/HttpClient is in packages\.ts and not in effect.*remove it/u
  );
});

await test("refuses an installed version PACKAGES does not say", () => {
  const data = honest();
  only(
    problemsOf({
      ...data,
      packages: {
        ...data.packages,
        effect: { ...EFFECT, version: "9.0.0" },
      },
    }),
    /effect is 9\.1\.0 installed and 9\.0\.0 in packages\.ts/u
  );
});

await test("refuses an installed package PACKAGES does not have", () => {
  const data = honest();
  const { effect: _, ...rest } = data.packages;
  const problems = problemsOf({ ...data, packages: rest });
  assert.match(
    problems[0] ?? "",
    /effect 9\.1\.0 is installed and not in packages\.ts/u
  );
});

await test("the root entry is a module only where PACKAGES lists it", () => {
  const data = honest();
  const listed = ["effect", "effect/Effect", "effect/http/HttpClient"];
  const withRoot: MapData = {
    ...data,
    packages: {
      ...data.packages,
      effect: { installed: true, modules: listed, version: "9.1.0" },
    },
    placements: [
      ...data.placements,
      { inProcess: "The barrel.", modules: ["effect"] },
    ],
  };
  assert.deepEqual(problemsOf(withRoot), []);
});

await test("refuses a module in no placement, and one in two", () => {
  const data = honest();
  only(
    problemsOf({ ...data, placements: data.placements.slice(1) }),
    /effect\/Effect is in no placement/u
  );
  only(
    problemsOf({
      ...data,
      placements: [
        ...data.placements,
        { inProcess: "Again.", modules: ["effect/Effect"] },
      ],
    }),
    /effect\/Effect is placed 2 times/u
  );
});

await test("refuses a placement naming a module PACKAGES lacks, or a row no area has", () => {
  const data = honest();
  only(
    problemsOf({
      ...data,
      placements: [
        ...data.placements,
        { inProcess: "Typo.", modules: ["effect/Efect"] },
      ],
    }),
    /places effect\/Efect, which no package/u
  );
  only(
    problemsOf({
      ...data,
      placements: [
        { modules: ["effect/Effect"], row: "no-such-row" },
        ...data.placements.slice(1),
      ],
    }),
    /row no-such-row, which no area has/u
  );
});

await test("refuses a duplicated row id", () => {
  const data = honest();
  const areas = [CORE, area("HTTP", [...HTTP.rows, row("effect-core")])];
  const problems = problemsOf({ ...data, areas });
  only(problems, /row effect-core \(HTTP\): the id is also used in Core/u);
});

await test("refuses a row with no evidence", () => {
  const data = honest();
  const withEvidence = (evidence: Row["evidence"]) =>
    problemsOf({
      ...data,
      areas: [area("Core", [row("effect-core", { evidence })]), HTTP],
    });
  only(
    withEvidence({ note: "a note alone" }),
    /has no engine, test, source or unverified/u
  );
  assert.deepEqual(withEvidence({ unverified: "Not run." }), []);
});

await test("refuses evidence paths that do not exist, in the repository or in a package", () => {
  const data = honest();
  const citing = (source: readonly string[]) =>
    problemsOf({
      ...data,
      areas: [
        area("Core", [row("effect-core", { evidence: { source } })]),
        HTTP,
      ],
    });
  assert.deepEqual(
    citing(["effect/src/Effect.ts", "@effect/sql-pg/src/PgClient.ts"]),
    []
  );
  only(
    citing(["effect/src/Nope.ts"]),
    /cites effect\/src\/Nope\.ts, and effect 9\.1\.0 has no src\/Nope\.ts/u
  );
  only(
    citing(["@effect/sql-mysql2/src/Client.ts"]),
    /@effect\/sql-mysql2 is in no package of packages\.ts/u
  );
  only(
    citing(["packages/iii-effect/tests/nope.test.ts"]),
    /cites packages\/iii-effect\/tests\/nope\.test\.ts, and it does not exist/u
  );
});

await test("refuses a document that differs from the data, or has lost a marker", () => {
  const data = honest();
  const root = workspace("doc", DIST);
  const { installed } = installedPackages(root);
  const changed: MapData = {
    ...data,
    areas: [
      area("Core", [row("effect-core", { onIii: "Something else." })]),
      HTTP,
    ],
  };
  only(
    mapProblems(changed, { document: documentFor(data), installed, root }),
    /docs\/effect-on-iii\.md's matrix differs.*run pnpm effect-map/u
  );
  only(
    mapProblems(data, {
      document: documentFor(data).replace(marker("HTTP"), ""),
      installed,
      root,
    }),
    /has no <!-- pnpm effect-map: HTTP -->/u
  );
});

await test("the document check ignores the formatter's column padding", () => {
  const data = honest();
  const root = workspace("padding", DIST);
  const padded = documentFor(data).replace(
    "| | Modules | Rows |",
    "|      | Modules   | Rows |"
  );
  assert.deepEqual(
    mapProblems(data, {
      document: padded,
      installed: installedPackages(root).installed,
      root,
    }),
    []
  );
});

await test("evidence renders compactly with paths shortened", () => {
  assert.equal(
    renderEvidence({
      engine: [
        "packages/iii-effect-adapters/live/lock.ts",
        "packages/iii-effect-workflow/live/order.ts",
      ],
      note: "Against a stand-in.",
      source: ["effect/src/Activity.ts"],
      test: ["packages/iii-effect/tests/contract.test.ts"],
      unverified: "SuspendOnFailure itself.",
    }),
    "engine: `live/lock.ts`, `iii-effect-workflow/live/order.ts`. test: `iii-effect/tests/contract.test.ts`. source: `effect/src/Activity.ts`. unverified: SuspendOnFailure itself. Against a stand-in"
  );
});

await test("a row renders with its status in bold and pipes escaped", () => {
  const table = renderArea(
    area("Core", [row("x", { capability: "`a | b`", status: "does-not-fit" })])
  );
  assert.equal(
    table.split("\n")[2],
    String.raw`| ${"`a \\| b`"} | In one process. | nothing: in-process | none | **does not fit** | test: ${"`tests/lock.test.ts`"} |`
  );
});

await test("counts modules by the status of their row, and unverified rows", () => {
  const data = honest();
  const counts = renderCounts({
    ...data,
    areas: [
      ...data.areas,
      area("More", [
        row("more", {
          evidence: { source: ["effect/src/Effect.ts"] },
          status: "designed",
        }),
      ]),
    ],
  });
  assert.match(counts, /\| \*\*works as is\*\* \| 1 \| 1 \|/u);
  assert.match(counts, /\| \*\*adapter built\*\* \| 1 \| 1 \|/u);
  assert.match(counts, /\| \*\*designed\*\* \| 0 \| 1 \|/u);
  assert.match(counts, /\| in one process, on no row \| 1 \| \|/u);
  assert.match(
    counts,
    /unverified: no `engine` or `test` evidence \| \| 1 \|/u
  );
  assert.match(counts, /\| total \| 3 \| 3 \|/u);
});

await test("the splice writes between markers and leaves the rest alone", () => {
  const before = `Intro\n\n${marker("A")}\nold table\n${END}\n\nNotes\n\n${marker("B")}\n${END}\nEnd`;
  const { problems, text } = splice(
    before,
    new Map([
      ["A", "| a |"],
      ["B", "| b |"],
    ])
  );
  assert.deepEqual(problems, []);
  assert.equal(
    text,
    `Intro\n\n${marker("A")}\n\n| a |\n\n${END}\n\nNotes\n\n${marker("B")}\n\n| b |\n\n${END}\nEnd`
  );
  assert.equal(
    splice(
      text,
      new Map([
        ["A", "| a |"],
        ["B", "| b |"],
      ])
    ).text,
    text
  );
  const unclosed = splice(
    `${marker("A")}\n${marker("B")}\n${END}`,
    new Map([
      ["A", "x"],
      ["B", "y"],
    ])
  );
  assert.match(
    unclosed.problems[0] ?? "",
    /opens <!-- pnpm effect-map: A --> and does not close it/u
  );
  const stray = splice(`${marker("Z")}\n${END}`, new Map());
  assert.match(stray.problems[0] ?? "", /no area has that title/u);
});

await test("a tarball's modules come from its file names, under npm's package/ folder", () => {
  const folder = path.join(scratch, "tarball");
  for (const file of DIST) {
    put(path.join(folder, "package", file));
  }
  put(path.join(folder, "package", "package.json"), "{}");
  assert.deepEqual(tarballModules("@effect/x", tarball(folder)), [
    "@effect/x/Effect",
    "@effect/x/http/HttpClient",
  ]);
});

await test("the registry step picks the line's release and reports and writes differences", () => {
  assert.equal(
    versionOnLine(["4.1.0", "4.2.0", "4.2.3", "4.3.0-beta.1"], "4.3.0", "4.2"),
    "4.2.3"
  );
  assert.equal(versionOnLine(["4.2.0", "4.2.1"], "4.2.1", "4.2"), "4.2.1");
  assert.equal(versionOnLine(["3.9.0"], "3.9.0", "4.2"), undefined);

  const data = honest();
  const published = new Map([
    [
      "effect",
      {
        modules: ["effect/Effect", "effect/http/HttpClient", "effect/New"],
        version: "9.1.1",
      },
    ],
    [
      "@effect/sql-pg",
      {
        modules: ["@effect/sql-pg/PgClient", "@effect/sql-pg/PgMigrator"],
        version: "9.1.1",
      },
    ],
    [
      "@effect/sql-d1",
      { modules: ["@effect/sql-d1/D1Client"], version: "9.1.0" },
    ],
  ]);
  assert.deepEqual(registryReport(data.packages, published, "9.1"), [
    "effect is 9.1.1 on npm and 9.1.0 in packages.ts",
    "effect/New is new in effect 9.1.1",
    "@effect/sql-pg is 9.1.1 on npm and 9.1.0 in packages.ts",
    "@effect/sql-pg/PgMigrator is new in @effect/sql-pg 9.1.1",
    "@effect/sql-d1 9.1.0 is on npm and not in packages.ts (1 modules)",
  ]);
  const root = workspace("registry", DIST);
  const next = updatedPackages(
    data.packages,
    published,
    installedPackages(root).installed
  );
  assert.deepEqual(
    next.effect,
    data.packages.effect,
    "installed packages are the check's"
  );
  assert.deepEqual(next["@effect/sql-pg"], {
    installed: false,
    modules: ["@effect/sql-pg/PgClient", "@effect/sql-pg/PgMigrator"],
    version: "9.1.1",
  });
  assert.equal(next["@effect/sql-d1"]?.version, "9.1.0");

  const source = `// Head.\nimport type { Packages } from "./types.ts";\n\nexport const PACKAGES: Readonly<\n  Record<string, unknown>\n> = {\n  old: 1,\n};\n\n// Tail.\n`;
  const written = packagesSource(source, { effect: EFFECT });
  assert.match(written, /^\/\/ Head\.\n/u);
  assert.match(written, /"effect": \{\n/u);
  assert.match(written, /\n\};\n\n\/\/ Tail\.\n$/u);
  assert.doesNotMatch(written, /old: 1/u);
});
