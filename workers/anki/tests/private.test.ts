import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

await test("the worker keeps function payloads out of the engine's traces, whatever the environment says", async () => {
  process.env.III_DISABLE_TRACE_PAYLOADS = "0";
  await import("iii-effect/private");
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
