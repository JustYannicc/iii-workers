import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

// The notes and pushed bytes must never be copied into the engine's traces: the worker turns the
// SDK's payload capture off itself, before it serves anything, whatever the environment says.
await test("the worker keeps function payloads out of traces, whatever the environment says", async () => {
  process.env.III_DISABLE_TRACE_PAYLOADS = "0";
  const { payloadsOffTraces } = await import("iii-effect/private");
  assert.equal(payloadsOffTraces(), true);
  assert.equal(process.env.III_DISABLE_TRACE_PAYLOADS, "1");
  const entry = await readFile(
    new URL("../src/index.ts", import.meta.url),
    "utf-8"
  );
  const firstImportOfPrivate = entry.indexOf('import "iii-effect/private";');
  assert.ok(
    firstImportOfPrivate !== -1,
    "src/index.ts must import iii-effect/private"
  );
  assert.ok(
    firstImportOfPrivate < entry.indexOf("runMain("),
    "src/index.ts must import iii-effect/private before it serves anything"
  );
});
