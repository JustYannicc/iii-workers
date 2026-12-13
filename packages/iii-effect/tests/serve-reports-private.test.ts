// With payloads off (`iii-effect/private`), what `serve` reports of a failed invocation holds none
// of the person's input or output: a schema issue, which quotes the value, is withheld.
import "../src/private.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { payloadsOffTraces } from "../src/payloads-off.ts";
import {
  outdatedCall,
  probing,
  reportedNames,
  reportsOf,
} from "./reporting.ts";

await test("this file runs with payloads off", () => {
  assert.equal(payloadsOffTraces(), true);
});

await test("an output that breaks its schema is reported without the value", async () => {
  const reports = await reportsOf(probing("bad-output"));
  assert.deepEqual(
    reports.map(({ name, message }) => [name, message]),
    [
      [
        "SchemaError",
        "test::probe: a value did not match its schema (the issue is withheld: payloads are off)",
      ],
    ]
  );
});

await test("no report holds the value", async () => {
  const reports = await reportsOf(probing("bad-output"));
  assert.deepEqual(
    reports.map(({ holdsSecret }) => holdsSecret),
    [false]
  );
});

await test("input that does not decode is not reported", async () => {
  assert.deepEqual(await reportsOf(outdatedCall), []);
});

await test("a defect and a typed failure are still reported", async () => {
  assert.deepEqual(await reportedNames(probing("die")), ["Error"]);
  assert.deepEqual(await reportedNames(probing("fail")), ["Refused"]);
});
