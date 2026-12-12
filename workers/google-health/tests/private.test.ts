import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// A person's health data must never be copied into the engine's traces: the worker turns
// the SDK's payload capture off itself, before it serves anything, whatever the environment says.
// The environment asks for payloads in traces before the module loads, as a deployment could.
process.env.III_DISABLE_TRACE_PAYLOADS = "0";
const { payloadsOffTraces } = await import("iii-effect/private");

await test("the worker keeps function payloads out of traces, whatever the environment says", async () => {
  assert.equal(payloadsOffTraces(), true);
  assert.equal(process.env.III_DISABLE_TRACE_PAYLOADS, "1");
  const entry = await readFile(
    new URL("../src/index.ts", import.meta.url),
    "utf-8"
  );
  const firstImport = entry.indexOf('import "iii-effect/private";');
  assert.ok(firstImport !== -1, "src/index.ts must import iii-effect/private");
  assert.equal(
    firstImport,
    entry.indexOf("import "),
    "src/index.ts must import iii-effect/private before anything else"
  );
  assert.ok(
    firstImport < entry.indexOf("runMain("),
    "before it serves anything"
  );
});
