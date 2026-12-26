// `serve` hands a failed invocation's cause to the `ErrorReporter`s in its context, as Effect's
// `HttpEffect` does: the worker's own failures, not the caller's or the rules' answers.
import assert from "node:assert/strict";

import { Cause, Effect, ErrorReporter } from "effect";
import { test } from "vitest";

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

const reportedCause = (failure: Refused) =>
  reportable("test::probe", Cause.fromReasons([Cause.makeFailReason(failure)]));

test("this file runs with payloads on", () => {
  assert.equal(payloadsOffTraces(), false);
});

test("a defect is reported with its message", async () => {
  const reports = await reportsOf(probing("die"));
  assert.deepEqual(namesAndMessages(reports), [["Error", "broken"]]);
});

test("a typed failure is reported, once even when the handler reports it too", async () => {
  assert.deepEqual(await reportedNames(probing("fail")), ["Refused"]);
  assert.deepEqual(await reportedNames(probing("self-report")), ["Refused"]);
  const reports = await reportsOf(probing("self-report"));
  assert.deepEqual(
    reports.map(({ code, holdsSecret, message, name }) => [
      name,
      message,
      code,
      holdsSecret,
    ]),
    [["Refused", "Refused", "Refused", false]]
  );
});

test("sanitized tagged failures preserve reporter controls without copying attributes", async () => {
  const reports: { attributes: string[]; name: string; severity: string }[] =
    [];
  const reporter = ErrorReporter.make(({ attributes, error, severity }) => {
    reports.push({
      attributes: Object.keys(attributes),
      name: error.name,
      severity,
    });
  });
  const ignored = Object.assign(new Refused({ reason: "expected" }), {
    [ErrorReporter.attributes]: { secret: "private" },
    [ErrorReporter.ignore]: true,
  });
  const warning = Object.assign(new Refused({ reason: "warning" }), {
    [ErrorReporter.attributes]: { secret: "private" },
    [ErrorReporter.severity]: "Warn" as const,
  });
  await Effect.runPromise(
    Effect.gen(function* reportAnnotatedFailures() {
      yield* ErrorReporter.report(reportedCause(ignored));
      yield* ErrorReporter.report(reportedCause(warning));
    }).pipe(Effect.provide(ErrorReporter.layer([reporter])))
  );

  assert.deepEqual(reports, [
    { attributes: [], name: "Refused", severity: "Warn" },
  ]);
});

test("a success, and input that does not decode, report nothing", async () => {
  assert.deepEqual(await reportsOf(probing("succeed")), []);
  assert.deepEqual(await reportsOf(outdatedCall), []);
});

test("an output that breaks its schema is reported by its place, without the value", async () => {
  const reports = await reportsOf(probing("bad-output"));
  assert.deepEqual(namesAndMessages(reports), [
    [
      "UnwrittenAnswerError",
      "test::probe ran, and its answer could not be written as its contract has it (at echoed): what it was asked to do may be done, so look before calling it again",
    ],
  ]);
  assert.deepEqual(
    reports.map(({ holdsSecret }) => holdsSecret),
    [false]
  );
});

test("the reporter's fiber holds no invocation, so no payload", async () => {
  const reports = await reportsOf(probing("die"));
  assert.deepEqual(
    reports.map(({ invocation }) => invocation),
    [undefined]
  );
});

test("the rules' refusals are left out; their being unavailable is not", () => {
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
  assert.ok(left[0] instanceof Error);
  assert.equal(left[0].name, "RulesUnavailable");
  assert.equal(left[0].message, "RulesUnavailable");
  assert.equal(
    "code" in left[0] ? left[0].code : undefined,
    "RulesUnavailable"
  );
});

test("a reporter that throws leaves the call's failure as it was", async () => {
  const throwing = ErrorReporter.make(() => {
    throw new Error("reporter broke");
  });
  const result = await resultWith([throwing], probing("fail"));
  assert.ok(result._tag === "Failure" && result.failure instanceof Refused);
});

test("with payloads on, a nested call's failure is reported with only its tag and code", async () => {
  const reports = await reportsOf(probing("nested"));
  assert.deepEqual(namesAndMessages(reports), [["CallFailed", "CallFailed"]]);
  assert.equal(reports[0]?.code, "invalid_output");
  assert.equal(reports[0]?.holdsSecret, false);
});
