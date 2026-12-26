// With payloads off (`iii-effect/private`), what `serve` reports of a failed invocation holds none
// of the person's input or output: a schema issue, which quotes the value, is withheld.
import "../src/private.ts";
import assert from "node:assert/strict";

import { Cause, Effect, Schema } from "effect";
import { test } from "vitest";

import { CallFailed } from "../src/index.ts";
import { payloadsOffTraces } from "../src/payloads-off.ts";
import { reportable } from "../src/report.ts";
import {
  outdatedCall,
  probing,
  reportedNames,
  reportsOf,
} from "./reporting.ts";

test("this file runs with payloads off", () => {
  assert.equal(payloadsOffTraces(), true);
});

test("an output that breaks its schema is reported without the value", async () => {
  const reports = await reportsOf(probing("bad-output"));
  assert.deepEqual(
    reports.map(({ name, message }) => [name, message]),
    [
      [
        "UnwrittenAnswerError",
        "test::probe ran, and its answer could not be written as its contract has it (at echoed): what it was asked to do may be done, so look before calling it again",
      ],
    ]
  );
});

test("no report holds the value", async () => {
  const reports = await reportsOf(probing("bad-output"));
  assert.deepEqual(
    reports.map(({ holdsSecret }) => holdsSecret),
    [false]
  );
});

test("input that does not decode is not reported", async () => {
  assert.deepEqual(await reportsOf(outdatedCall), []);
});

test("a defect and a typed failure are still reported", async () => {
  assert.deepEqual(await reportedNames(probing("die")), ["Error"]);
  assert.deepEqual(await reportedNames(probing("fail")), ["Refused"]);
});

test("a nested call's failure is reported with its code, not its message", async () => {
  const reports = await reportsOf(probing("nested"));
  assert.deepEqual(
    reports.map(({ holdsSecret, message, name }) => [
      name,
      message,
      holdsSecret,
    ]),
    [["CallFailed", "CallFailed", false]]
  );
  assert.equal(reports[0]?.code, "invalid_output");
});

test("a nested call's failure is withheld as a typed failure too", () => {
  const failed = new CallFailed({
    code: "undecodable_failure",
    functionId: "test::callee",
    message: "s3cret",
  });
  const [reason] = reportable("test::probe", Cause.fail(failed)).reasons;
  assert.ok(reason?._tag === "Fail" && reason.error instanceof Error);
  assert.equal(reason.error.name, "CallFailed");
  assert.equal(
    "code" in reason.error ? reason.error.code : undefined,
    "undecodable_failure"
  );
  assert.equal(reason.error.message, "CallFailed");
});

test("a defect made from a schema error is withheld", () => {
  const schemaError = Effect.runSync(
    Effect.flip(Schema.decodeUnknownEffect(Schema.Finite)("s3cret"))
  );
  const wrapped = new Error("s3cret", { cause: schemaError });
  const [reason] = reportable("test::probe", Cause.die(wrapped)).reasons;
  assert.ok(reason?._tag === "Die" && reason.defect instanceof Error);
  assert.equal(reason.defect.name, "SchemaError");
  assert.equal(reason.defect.message.includes("s3cret"), false);
});
