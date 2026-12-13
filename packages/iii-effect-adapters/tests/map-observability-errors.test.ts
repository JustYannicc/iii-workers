// `ErrorReporter` around a served function, with no engine: `serve` reports a failed invocation's
// cause to the reporters in its context, as `HttpEffect` does a request's.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, ErrorReporter, Exit } from "effect";

import { invoke, Refused } from "./support/map-obs-invoke.ts";

const recording = () => {
  const seen: { message: string; name: string; severity: string }[] = [];
  const reporter = ErrorReporter.make(({ error, severity }) => {
    seen.push({ message: error.message, name: error.name, severity });
  });
  return { around: ErrorReporter.layer([reporter]), seen };
};

const refuse = new Refused({ reason: "no" });

await test("serve reports a failed invocation's cause to the reporters in its context", async () => {
  const { around, seen } = recording();
  const died = await invoke(Effect.die(new Error("broken")), { around });
  assert.ok(Exit.isFailure(died.exit));
  const failed = await invoke(Effect.fail(refuse), { around });
  assert.ok(Exit.isFailure(failed.exit));
  const [event] = failed.events;
  assert.equal(event?.outcome, "failure");
  assert.deepEqual(
    seen.map(({ name, message }) => [name, message]),
    [
      ["Error", "broken"],
      ["Refused", ""],
    ]
  );
});

await test("a handler that reports its own failure is reported once", async () => {
  const { around, seen } = recording();
  await invoke(Effect.withErrorReporting(Effect.fail(refuse)), { around });
  await invoke(
    Effect.withErrorReporting(Effect.die(new Error("broken")), {
      defectsOnly: true,
    }),
    { around }
  );
  assert.deepEqual(
    seen.map(({ name, message }) => [name, message]),
    [
      ["Refused", ""],
      ["Error", "broken"],
    ]
  );
});
