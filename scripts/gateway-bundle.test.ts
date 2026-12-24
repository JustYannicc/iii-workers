import assert from "node:assert/strict";
import path from "node:path";

import { build } from "rolldown";
import { test } from "vitest";

import { gatewayBundle } from "./gateway-bundle.ts";

/** A build of `contents` as the module `file`, a path from the repository, with the guard on. */
const guarded = async (
  file: string,
  contents: string,
  external: string[] = []
) => {
  const entry = path.resolve(file);
  return await build({
    external: external.map((name) => new RegExp(`^${name}(?:/|$)`, "u")),
    input: entry,
    logLevel: "silent",
    output: { codeSplitting: false, format: "esm" },
    platform: "node",
    plugins: [
      {
        name: "source",
        load: (id) =>
          id === entry ? { code: contents, moduleType: "ts" } : null,
        resolveId: (id) => (id === entry ? entry : null),
      },
      gatewayBundle,
    ],
    resolve: {
      alias: { reportAlias: path.resolve("workers/watch/src/report.ts") },
    },
    write: false,
  });
};

const bundle = async (contents: string, external: string[] = []) =>
  await guarded("workers/gateway/entry.ts", contents, external);

test("a re-export through an alias still names the resolved Watch input", async () => {
  await assert.rejects(
    bundle('export { StatusView } from "reportAlias"'),
    /workers\/watch\/src\/report\.ts/u
  );
});

for (const [how, contents] of [
  ["a dynamic import", 'import("watch/report")'],
  ["a require", 'console.log(require("watch/report"))'],
  ["an import under a cast", 'import("watch/report" as string)'],
  ["a require under a cast", '(require as NodeJS.Require)("watch/report")'],
  ["an import", 'import { x } from "watch/report"; console.log(x)'],
  ["a re-export", 'export { x } from "watch/report"'],
] as const) {
  test(`${how} left to the runtime still names the forbidden module`, async () => {
    await assert.rejects(bundle(contents, ["watch"]), /watch\/report/u);
  });
}

for (const [how, contents, says] of [
  ["a computed import", "import(process.argv[2])", /import\(\) of a computed/u],
  [
    "an import of a constant",
    'const id = "watch/report"; import(id)',
    /import\(\) of a computed/u,
  ],
  [
    "a computed import in a try",
    "try { await import(process.argv[2]) } catch {}",
    /import\(\) of a computed/u,
  ],
  [
    "a computed import.defer",
    "import.defer(process.argv[2])",
    /import\(\) of a computed/u,
  ],
  [
    "a computed import.source",
    "import.source(process.argv[2])",
    /import\(\) of a computed/u,
  ],
  [
    "a computed require between two strings",
    `console.log("require('"); require(process.argv[2]); console.log("')")`,
    /require\(\) of a computed/u,
  ],
  [
    "a computed require",
    'const id = "watch/report"; require(id)',
    /require\(\) of a computed/u,
  ],
  [
    "a require declared for types only",
    "declare const require: any; require(process.argv[2])",
    /require\(\) of a computed/u,
  ],
  [
    "a require declared as a class",
    "declare class require { constructor(id: string) } require(process.argv[2])",
    /require\(\) of a computed/u,
  ],
  [
    "a require imported as a type",
    'import type { require } from "y"; require(process.argv[2])',
    /require\(\) of a computed/u,
  ],
  [
    "a require among value imports, as a type",
    'import { type require, y } from "y"; y(); require(process.argv[2])',
    /require\(\) of a computed/u,
  ],
  [
    "require.call",
    "require.call(null, process.argv[2])",
    /indirect use of require/u,
  ],
  [
    "require.main.require",
    "require.main.require(process.argv[2])",
    /indirect use of require/u,
  ],
  [
    "a require of its own making",
    'import { createRequire } from "node:module"; createRequire(import.meta.url)("watch/report")',
    /createRequire/u,
  ],
  [
    "a require made through the module's namespace",
    'import * as node from "node:module"; node.createRequire(import.meta.url)("watch/report")',
    /createRequire/u,
  ],
  [
    "a require imported as a type with require",
    'import type require = require("y"); require(process.argv[2])',
    /require\(\) of a computed/u,
  ],
  [
    "a cast module.require",
    "(module as any).require(process.argv[2])",
    /indirect use of require/u,
  ],
  [
    "module.require past a non-null",
    "module!.require(process.argv[2])",
    /indirect use of require/u,
  ],
  [
    "a cast require",
    "(require as any)(process.argv[2])",
    /require\(\) of a computed/u,
  ],
  [
    "a cast require.main",
    "(require.main as any).require(process.argv[2])",
    /indirect use of require/u,
  ],
  [
    "require.main kept for later",
    "const main = require.main; main?.require(process.argv[2])",
    /indirect use of require/u,
  ],
  [
    "require taken out of require.main",
    "const { require: load } = require.main; load(process.argv[2])",
    /indirect use of require/u,
  ],
  [
    "require.cache",
    "require.cache[process.argv[2]].require(process.argv[3])",
    /indirect use of require/u,
  ],
  [
    "require.extensions",
    'require.extensions[".js"](module, process.argv[2])',
    /indirect use of require/u,
  ],
  [
    "require taken out of module",
    "const { require: load } = module; load(process.argv[2])",
    /indirect use of require/u,
  ],
  [
    "createRequire as a string",
    'import * as node from "node:module"; node["createRequire"](import.meta.url)("watch/report")',
    /createRequire/u,
  ],
  [
    "createRequire imported as a string",
    'import { "createRequire" as make } from "node:module"; make(import.meta.url)("watch/report")',
    /createRequire/u,
  ],
  [
    "createRequire in a template",
    'import * as node from "node:module"; node[`createRequire`](import.meta.url)("watch/report")',
    /createRequire/u,
  ],
  [
    "a parameter property beside a computed require",
    "export class H { constructor(private module: string) { require(module); } }",
    /require\(\) of a computed/u,
  ],
  [
    "the loader under Module",
    'import Module from "node:module"; Module._load(process.argv[2])',
    /_load/u,
  ],
  [
    "process.mainModule",
    "process.mainModule.require(process.argv[2])",
    /mainModule/u,
  ],
  [
    "an alias of require",
    'const id = "watch/report"; const load = require; load(id)',
    /indirect use of require/u,
  ],
  [
    "require handed on",
    "globalThis.load = [require]",
    /indirect use of require/u,
  ],
  [
    "module.require",
    'module.require("watch/report")',
    /indirect use of require/u,
  ],
] as const) {
  test(`${how} cannot hide a runtime dependency`, async () => {
    await assert.rejects(bundle(contents), says);
  });
}

test("a require of the file's own, and a choice between literals, stay allowed", async () => {
  const result = await bundle(
    'const own = (require: (id: string) => string) => require(process.argv[2] ?? ""); console.log(own); import(process.argv[2] ? "watching/a" : "watching/b");',
    ["watching"]
  );
  assert.equal(result.output.length, 1);
});

test("require.resolve and a check for the main module stay allowed", async () => {
  await assert.doesNotReject(
    bundle(
      'console.log(require.resolve("node:fs"), require.main === module, (require.main as unknown) !== module)'
    )
  );
});

for (const [what, contents] of [
  ["an index signature", "export interface A { [module: string]: number }"],
  ["a function type", "export type F = (module: string, require: F) => void;"],
  ["a method's signature", "export interface B { load(module: string): void }"],
  [
    "an overload",
    "export function f(module: string): void; export function f(module: unknown) { console.log(module); }",
  ],
  [
    "a parameter property",
    "export class H { constructor(private module: string) { console.log(module, this.module); } }",
  ],
  ["typeof require", "export type R = typeof require;"],
  [
    "a decorator and an accessor",
    "const d = (v: unknown) => v; @d export class C { accessor one = 1; }",
  ],
  ["a literal under a cast", 'import("watching/a" as string);'],
] as const) {
  test(`${what} is no load`, async () => {
    await assert.doesNotReject(bundle(contents, ["watching"]));
  });
}

test("type imports, dependency names and unrelated packages stay allowed", async () => {
  const result = await bundle(
    'import type { StatusView } from "watch/report"; export const manifest = { watch: "workspace:*" }; import "watching";',
    ["watching"]
  );
  assert.deepEqual(result.output[0].imports, ["watching"]);
});

for (const file of [
  "node_modules/@iii-workers/pools-tools/index.js",
  "packages/managed-contract/src/index.ts",
  "packages/health-contract/src/runtime.ts",
  "node_modules/managed-contract/src/extra.ts",
  "node_modules/health-contract/src/extra.ts",
  "workers/pools/src/index.ts",
  "workers/gateway/src/team/managed-recovery.ts",
  "workers/gateway/src/team/runtime.ts",
  "workers/gateway/src/team/runtime.ts?worker",
  "workers/gateway/src/team/dispatch-attempt.ts",
]) {
  test(`the ordinary bundle refuses ${file}`, async () => {
    await assert.rejects(
      guarded(file, "export const value = 1"),
      (error: Error) => error.message.includes(file)
    );
  });
}

for (const file of [
  "packages/managed-contract/src/routes.ts",
  "packages/managed-contract/src/status.ts",
  "packages/health-contract/src/tools.ts",
  "packages/health-contract/src/view.ts",
  "packages/health-contract/src/status.ts",
  "packages/health-contract/src/status-unavailable.ts",
  "packages/health-contract/src/forecast.ts",
  "packages/health-contract/src/forecast-view.ts",
  "packages/health-contract/src/gauges.ts",
  "packages/health-contract/src/quota-speed.ts",
  "packages/health-contract/src/gauge-source.ts",
  "packages/health-contract/src/live-limits.ts",
  "packages/health-contract/src/claude-weeks.ts",
  "packages/health-contract/src/live-limits-source.ts",
  "packages/health-contract/src/claude-weeks-source.ts",
  "packages/health-contract/src/planning-status.ts",
  "packages/health-contract/src/planning-status-source.ts",
  "packages/health-contract/src/dashboard-input.ts",
]) {
  test(`${file} is allowed but cannot bring Watch along`, async () => {
    const clean = await guarded(file, "export const value = 1");
    assert.equal(clean.output.length, 1);
    await assert.rejects(
      guarded(
        file,
        'export { StatusView } from "../../../workers/watch/src/report.ts"'
      ),
      /workers\/watch\/src\/report\.ts/u
    );
  });
}

test("a contract left external would hide its dependencies", async () => {
  await assert.rejects(
    bundle('import("health-contract/view")', ["health-contract"]),
    /health-contract\/view/u
  );
});
