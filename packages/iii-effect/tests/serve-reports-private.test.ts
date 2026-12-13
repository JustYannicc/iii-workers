// With payloads off (`iii-effect/private`), what `serve` reports of a failed invocation holds none
// of the person's input or output: a schema issue, which quotes the value, is withheld.
import "../src/private.ts";
import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, Effect, Schema } from "effect";

import { CallFailed } from "../src/index.ts";
import { payloadsOffTraces } from "../src/payloads-off.ts";
import { reportable } from "../src/report.ts";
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

await test("a nested call's failure is reported with its code, not its message", async () => {
  const reports = await reportsOf(probing("nested"));
  assert.deepEqual(
    reports.map(({ holdsSecret, message, name }) => [
      name,
      message,
      holdsSecret,
    ]),
    [
      [
        "CallFailed",
        "test::callee failed with invalid_output (the message is withheld: payloads are off)",
        false,
      ],
    ]
  );
});

await test("a nested call's failure is withheld as a typed failure too", () => {
  const failed = new CallFailed({
    code: "undecodable_failure",
    functionId: "test::callee",
    message: "s3cret",
  });
  const [reason] = reportable("test::probe", Cause.fail(failed)).reasons;
  assert.ok(reason?._tag === "Fail" && reason.error instanceof CallFailed);
  assert.equal(reason.error.code, "undecodable_failure");
  assert.equal(reason.error.message.includes("s3cret"), false);
});

await test("a defect made from a schema error is withheld", () => {
  const schemaError = Effect.runSync(
    Effect.flip(Schema.decodeUnknownEffect(Schema.Finite)("s3cret"))
  );
  const wrapped = new Error("s3cret", { cause: schemaError });
  const [reason] = reportable("test::probe", Cause.die(wrapped)).reasons;
  assert.ok(reason?._tag === "Die" && reason.defect instanceof Error);
  assert.equal(reason.defect.name, "SchemaError");
  assert.equal(reason.defect.message.includes("s3cret"), false);
});
