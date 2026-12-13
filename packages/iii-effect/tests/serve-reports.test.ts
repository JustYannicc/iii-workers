// `serve` hands a failed invocation's cause to the `ErrorReporter`s in its context, as Effect's
// `HttpEffect` does: the worker's own failures, not the caller's or the rules' answers.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Cause, ErrorReporter } from "effect";

import { payloadsOffTraces } from "../src/payloads-off.ts";
import { reportable } from "../src/report.ts";
import { Denied, Held, InvalidInput, RulesUnavailable } from "../src/wire.ts";
import {
  outdatedCall,
  probing,
  Refused,
  reportedNames,
  reportsOf,
  resultWith,
} from "./reporting.ts";

const namesAndMessages = (
  reports: readonly { name: string; message: string }[]
) => reports.map(({ name, message }) => [name, message]);

await test("this file runs with payloads on", () => {
  assert.equal(payloadsOffTraces(), false);
});

await test("a defect is reported with its message", async () => {
  const reports = await reportsOf(probing("die"));
  assert.deepEqual(namesAndMessages(reports), [["Error", "broken"]]);
});

await test("a typed failure is reported, once even when the handler reports it too", async () => {
  assert.deepEqual(await reportedNames(probing("fail")), ["Refused"]);
  assert.deepEqual(await reportedNames(probing("self-report")), ["Refused"]);
});

await test("a success, and input that does not decode, report nothing", async () => {
  assert.deepEqual(await reportsOf(probing("succeed")), []);
  assert.deepEqual(await reportsOf(outdatedCall), []);
});

await test("with payloads on, an output that breaks its schema is reported with the issue as written", async () => {
  const reports = await reportsOf(probing("bad-output"));
  assert.deepEqual(namesAndMessages(reports), [
    ["SchemaError", '"s3cret" is longer than two characters\n  at ["echoed"]'],
  ]);
  assert.deepEqual(
    reports.map(({ holdsSecret }) => holdsSecret),
    [true]
  );
});

await test("the reporter's fiber holds no invocation, so no payload", async () => {
  const reports = await reportsOf(probing("die"));
  assert.deepEqual(
    reports.map(({ invocation }) => invocation),
    [undefined]
  );
});

await test("the rules' refusals are left out; their being unavailable is not", () => {
  const message = "m";
  const cause = Cause.fromReasons<unknown>([
    Cause.makeFailReason(new Denied({ message })),
    Cause.makeFailReason(new Held({ message })),
    Cause.makeFailReason(new InvalidInput({ message })),
    Cause.makeFailReason(new RulesUnavailable({ message })),
  ]);
  const left = reportable("test::probe", cause).reasons.map((reason) =>
    reason._tag === "Fail" ? reason.error : undefined
  );
  assert.equal(left.length, 1);
  assert.ok(left[0] instanceof RulesUnavailable);
});

await test("a reporter that throws leaves the call's failure as it was", async () => {
  const throwing = ErrorReporter.make(() => {
    throw new Error("reporter broke");
  });
  const result = await resultWith([throwing], probing("fail"));
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
});

await test("with payloads on, a nested call's failure is reported with its message", async () => {
  const reports = await reportsOf(probing("nested"));
  assert.deepEqual(namesAndMessages(reports), [
    ["CallFailed", '"s3cret" is longer than two characters'],
  ]);
});
