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
