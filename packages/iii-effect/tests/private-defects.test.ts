// Observe the Error before the SDK turns it into an InvocationError.
import "../src/private.ts";
import assert from "node:assert/strict";
import { inspect } from "node:util";

import { Cause, Effect, ErrorReporter, Exit, Layer, Schema } from "effect";
import { test } from "vitest";

import { setFailureWireModeForTests } from "../src/failure-wire-mode.ts";
import type { FailureWireMode } from "../src/failure-wire-mode.ts";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import { reportable } from "../src/report.ts";
import { cleanExit } from "../src/tracer.ts";
import { wireError } from "../src/wire.ts";
import { wireWorker } from "./across-call-wire.ts";
import { at } from "./events.ts";
import { Refused } from "./reporting.ts";

const crash = defineFunction({
  description: "Fails unexpectedly.",
  id: "test::crash",
  input: Schema.String,
  output: Schema.String,
});

const defect = () =>
  Object.assign(
    new Error("MarkerMessage", { cause: new Error("MarkerCause") }),
    {
      _tag: "MarkerTag",
      code: "MarkerCode",
      detail: { value: "MarkerNested" },
      name: "MarkerName",
      stack: "MarkerStack",
    }
  );

const invoke = async (mode: FailureWireMode) => {
  const restore = setFailureWireModeForTests(mode);
  try {
    const worker = wireWorker();
    const live = serve(implement(crash, () => Effect.die(defect()))).pipe(
      Layer.provide(worker.layer)
    );
    const thrown = await Effect.runPromise(
      Effect.promise(async () => {
        const handler = worker.sdk.handlers.get(crash.id);
        assert.ok(handler);
        try {
          await handler("input");
        } catch (error) {
          return error;
        }
        return assert.fail("expected the handler to throw");
      }).pipe(Effect.provide(live))
    );
    assert.ok(thrown instanceof Error);
    assert.equal(worker.events.length, 1);
    return { event: worker.events[0], thrown };
  } finally {
    restore();
  }
};

const assertPrivate = (error: Error) => {
  assert.doesNotMatch(
    inspect(error, { depth: null, showHidden: true }),
    /Marker/u
  );
  assert.equal(error.name, "Error");
  assert.equal(error.stack, undefined);
  assert.equal(error.cause, undefined);
};

for (const mode of ["legacy", "redacted"] as const) {
  test(`${mode} still recovers declared fields and distinguishes interruption`, async () => {
    const restore = setFailureWireModeForTests(mode);
    try {
      const probe = defineFunction({ ...crash, error: Refused });
      const live = serve(
        implement(probe, (input) =>
          input === "stop"
            ? Effect.interrupt
            : Effect.fail(new Refused({ reason: input }))
        )
      ).pipe(
        Layer.provideMerge(
          testLayer({
            name: "test",
            caller: {
              function: "test::caller",
              invocation: "call-1",
              worker: "test",
            },
          })
        )
      );
      const [failure, interrupted] = await Effect.runPromise(
        Effect.all([
          Effect.flip(call(probe, "MarkerReason")),
          Effect.flip(call(probe, "stop")),
        ]).pipe(Effect.provide(live))
      );
      assert.ok(failure instanceof Refused);
      assert.equal(failure.reason, "MarkerReason");
      assert.ok(interrupted instanceof CallFailed);
      assert.equal(interrupted.code, "interrupted");
    } finally {
      restore();
    }
  });

  test(`${mode} keeps defects out of the emitted invocation event`, async () => {
    const { event } = await invoke(mode);
    assert.equal(event?.outcome, "failure");
    assert.equal(event?.level, "error");
    assert.doesNotMatch(JSON.stringify(event), /Marker/u);
    assert.equal(at(event, "error.message"), "[redacted]");
    assert.equal(at(event, "error.stack"), undefined);
  });

  test(`${mode} passes only a fixed defect description to the SDK`, async () => {
    const { thrown } = await invoke(mode);
    for (const error of [
      thrown,
      wireError(crash, Cause.fail(defect()), { format: mode }),
      wireError(crash, Cause.die("MarkerString"), { format: mode }),
    ]) {
      assertPrivate(error);
      if (mode === "legacy") {
        assert.equal(error.message, "[redacted]");
      } else {
        assert.deepEqual(JSON.parse(error.message), {
          "iii-effect": 1,
          error: { code: "invocation_failed", message: "[redacted]" },
          origin: crash.id,
        });
      }
    }
  });
}

test("the Effect span receives a stackless defect", () => {
  const exit = cleanExit(Exit.die(defect()));
  assert.ok(Exit.isFailure(exit));
  const error = Cause.squash(exit.cause);
  assert.ok(error instanceof Error);
  assertPrivate(error);
  assert.equal(error.message, "[redacted]");
});

test("reporters learn no identifiers from a defect, even one with a tag", () => {
  for (const value of [
    new Error("MarkerMessage"),
    defect(),
    new CallFailed({
      code: "MarkerCode",
      functionId: crash.id,
      message: "MarkerMessage",
    }),
  ]) {
    const cause = Cause.die(value);
    const error = Cause.squash(reportable(crash.id, cause));
    assert.equal(Cause.squash(reportable(crash.id, cause)), error);
    assert.ok(error instanceof Error);
    assertPrivate(error);
    assert.equal(error.message, "[redacted]");
  }
});

test("private defect reports still respect severity and ignore", async () => {
  const reports: string[] = [];
  const reporter = ErrorReporter.make(({ severity, error }) => {
    reports.push(severity);
    assert.equal(error.message, "[redacted]");
  });
  const ignored = Object.assign(defect(), { [ErrorReporter.ignore]: true });
  const warning = Object.assign(defect(), { [ErrorReporter.severity]: "Warn" });
  await Effect.runPromise(
    ErrorReporter.report(
      reportable(
        crash.id,
        Cause.combine(Cause.die(ignored), Cause.die(warning))
      )
    ).pipe(Effect.provide(ErrorReporter.layer([reporter])))
  );
  assert.deepEqual(reports, ["Warn"]);
});
