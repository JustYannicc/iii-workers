// `iii-effect/private` keeps payloads out of traces whatever the environment says, before anything
// imported after it loads, and the SDK still reads the switch the way the helper sets it.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const entry = new URL("fixtures/private-first.ts", import.meta.url);

/** Runs the fixture entry with the switch as `value` (`undefined`: not set): what it printed. */
const run = (value: string | undefined): string => {
  const env = { ...process.env };
  delete env.III_DISABLE_TRACE_PAYLOADS;
  if (value !== undefined) {
    env.III_DISABLE_TRACE_PAYLOADS = value;
  }
  return execFileSync(process.execPath, [fileURLToPath(entry)], {
    encoding: "utf-8",
    env,
  });
};

// Each value in a process of its own, started once, before the tests.
const UNSET = "(unset)";
const printed = new Map(
  ["0", "", "false", "no", UNSET].map((value) => [
    value,
    run(value === UNSET ? undefined : value),
  ])
);

/** A module imported after the helper already finds the switch on, whatever `value` was. */
const staysOff = (value: string) => () => {
  assert.equal(
    printed.get(value),
    '{"atLoad":"1"}\n{"afterLoad":"1","off":true}\n'
  );
};

await test(
  'III_DISABLE_TRACE_PAYLOADS="0" does not turn payloads back on',
  staysOff("0")
);
await test(
  'III_DISABLE_TRACE_PAYLOADS="" does not turn payloads back on',
  staysOff("")
);
await test(
  'III_DISABLE_TRACE_PAYLOADS="false" does not turn payloads back on',
  staysOff("false")
);
await test(
  'III_DISABLE_TRACE_PAYLOADS="no" does not turn payloads back on',
  staysOff("no")
);
await test("an unset III_DISABLE_TRACE_PAYLOADS is turned on", staysOff(UNSET));

// The helper is only right while the SDK reads the switch per invocation with this test. An SDK
// that reads it once at load, under another name or with another test fails here.
await test("iii-sdk reads the switch on each invocation, as the helper sets it", () => {
  const require = createRequire(import.meta.url);
  const sdk = path.join(path.dirname(require.resolve("iii-sdk")), "index.mjs");
  const source = readFileSync(sdk, "utf-8");
  const reads = [...source.matchAll(/III_DISABLE_TRACE_PAYLOADS/gu)];
  assert.equal(reads.length, 2, "one read, of two comparisons");
  assert.match(
    source,
    /wrapHandler\(functionId, handler\) \{\s*return async \([^)]*\) => \{\s*const tracePayloads = !\(process\.env\.III_DISABLE_TRACE_PAYLOADS === "1" \|\| process\.env\.III_DISABLE_TRACE_PAYLOADS\?\.toLowerCase\(\) === "true"\);/u
  );
});
