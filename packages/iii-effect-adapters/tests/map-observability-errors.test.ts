// `ErrorReporter` around a served function, with no engine: what a reporter sees of a failed
// invocation today, and, as a todo, what it would see once `serve` reports like `HttpEffect` does.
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

await test("a reporter sees nothing of a failed invocation unless the handler reports itself", async () => {
  const silent = recording();
  const failed = await invoke(Effect.fail(refuse), { around: silent.around });
  assert.ok(Exit.isFailure(failed.exit));
  assert.deepEqual(silent.seen, []);
  const [event] = failed.events;
  assert.equal(event?.outcome, "failure");

  const died = await invoke(Effect.die(new Error("broken")), {
    around: silent.around,
  });
  assert.ok(Exit.isFailure(died.exit));
  assert.deepEqual(silent.seen, []);

  const reporting = recording();
  await invoke(Effect.withErrorReporting(Effect.fail(refuse)), {
    around: reporting.around,
  });
  await invoke(
    Effect.withErrorReporting(Effect.die(new Error("broken")), {
      defectsOnly: true,
    }),
    { around: reporting.around }
  );
  assert.deepEqual(
    reporting.seen.map(({ name, message }) => [name, message]),
    [
      ["Refused", ""],
      ["Error", "broken"],
    ]
  );
});

await test(
  "serve reports a failed invocation's cause to the reporters in its context",
  {
    todo: "serve.ts: report the exit's cause (ErrorReporter.report) when an invocation fails, as HttpEffect does",
  },
  async () => {
    const { around, seen } = recording();
    await invoke(Effect.die(new Error("broken")), { around });
    assert.deepEqual(
      seen.map(({ message }) => message),
      ["broken"]
    );
  }
);
