import assert from "node:assert/strict";
import path from "node:path";

import { build } from "esbuild";
import { test } from "vitest";

import { gatewayBundle } from "./gateway-bundle.ts";

const bundle = async (contents: string, external: string[] = []) =>
  await build({
    alias: { reportAlias: "./workers/watch/src/report.ts" },
    bundle: true,
    external,
    format: "esm",
    logLevel: "silent",
    plugins: [gatewayBundle],
    stdin: {
      contents,
      loader: "ts",
      resolveDir: path.resolve("workers/gateway"),
    },
    write: false,
  });

test("a re-export through an alias still names the resolved Watch input", async () => {
  await assert.rejects(
    bundle('export { StatusView } from "reportAlias"'),
    /workers\/watch\/src\/report\.ts/u
  );
});

test("a dynamic import left to the runtime still names the forbidden module", async () => {
  await assert.rejects(
    bundle('import("watch/report")', ["watch"]),
    /watch\/report/u
  );
});

test("a computed import cannot disappear from the build graph", async () => {
  await assert.rejects(
    bundle('const id = "watch/report"; import(id)'),
    /unsupported-dynamic-import|not a string literal/u
  );
});

test("a computed require cannot disappear from the build graph", async () => {
  await assert.rejects(
    bundle('const id = "watch/report"; require(id)'),
    /unsupported-require-call|not a string literal/u
  );
});

test("an alias of require cannot hide a runtime dependency", async () => {
  await assert.rejects(
    bundle('const id = "watch/report"; const load = require; load(id)'),
    /Indirect calls to "require"/u
  );
});

test("type imports, dependency names and unrelated packages stay allowed", async () => {
  const result = await bundle(
    'import type { StatusView } from "watch/report"; export const manifest = { watch: "workspace:*" }; import "watching";',
    ["watching"]
  );
  assert.equal(result.errors.length, 0);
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
      build({
        bundle: true,
        logLevel: "silent",
        plugins: [gatewayBundle],
        stdin: { contents: "export const value = 1", sourcefile: file },
        write: false,
      }),
      (error: Error) => error.message.includes(file)
    );
  });
}

const contractInput = async (sourcefile: string, contents: string) =>
  await build({
    bundle: true,
    format: "esm",
    logLevel: "silent",
    plugins: [gatewayBundle],
    stdin: {
      contents,
      sourcefile,
      resolveDir: path.dirname(path.resolve(sourcefile)),
    },
    write: false,
  });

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
    const clean = await contractInput(file, "export const value = 1");
    assert.equal(clean.errors.length, 0);
    await assert.rejects(
      contractInput(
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
