// What a home holds stays out of the engine's traces: the worker turns trace payloads off before
// anything is served, whatever the environment said.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

process.env.III_DISABLE_TRACE_PAYLOADS = "0";
await import("iii-effect/private");

await test("trace payloads are off once the worker's first import has run", async () => {
  assert.equal(process.env.III_DISABLE_TRACE_PAYLOADS, "1");
  const entry = await readFile(
    new URL("../src/index.ts", import.meta.url),
    "utf-8"
  );
  assert.equal(
    entry.indexOf('import "iii-effect/private";'),
    entry.indexOf("import "),
    "src/index.ts imports iii-effect/private before anything else"
  );
});
