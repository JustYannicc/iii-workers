// callDrive on calls the engine ends: which of them a caller may send again.
import assert from "node:assert/strict";

import { ServiceRefused } from "connect/service";
import { withConnect } from "connect/testing";
import { Effect, Schema } from "effect";
import { CallFailed, implement, serve } from "iii-effect";
import { defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { callDrive, reads, writes } from "../src/index.ts";

const Input = Schema.Struct({ id: Schema.String });
const Output = Schema.Struct({ id: Schema.String });
const make = defineFunction({
  ...writes,
  description: "Makes one.",
  error: ServiceRefused,
  id: "google-drive::files::create",
  input: Input,
  output: Output,
});
const get = defineFunction({
  ...reads,
  description: "Reads one.",
  error: ServiceRefused,
  id: "google-drive::files::get",
  input: Input,
  output: Output,
});

/** A change and a read, both ended by the engine with `code`. */
const ended = async (code: string) => {
  const { run } = withConnect(
    serve(implement(make, Effect.succeed), implement(get, Effect.succeed)),
    { body: {}, status: 200 },
    {
      intercept: ({ functionId }) =>
        Effect.fail(new CallFailed({ code, functionId, message: "ended" })),
    }
  );
  return [
    await run(Effect.flip(callDrive(make, { id: "a" }))),
    await run(Effect.flip(callDrive(get, { id: "a" }))),
  ].map((result) =>
    result._tag === "Success" ? result.success._tag : "answered"
  );
};

test.each([
  ["function_not_found", "ServiceUnavailable", "ServiceUnavailable"],
  ["caller_unanswered", "ServiceUnavailable", "ServiceUnavailable"],
  ["invalid_input", "ServiceRefused", "ServiceRefused"],
  ["FORBIDDEN", "ServiceRefused", "ServiceRefused"],
  ["denied", "ServiceRefused", "ServiceRefused"],
  ["held", "ServiceRefused", "ServiceRefused"],
  ["rules_unavailable", "ServiceRefused", "ServiceRefused"],
  // From here on Drive may have done what the change asked.
  ["TIMEOUT", "UnexpectedAnswer", "ServiceUnavailable"],
  ["invocation_stopped", "UnexpectedAnswer", "UnexpectedAnswer"],
  ["interrupted", "UnexpectedAnswer", "UnexpectedAnswer"],
  ["invalid_output", "UnexpectedAnswer", "UnexpectedAnswer"],
  ["undecodable_failure", "UnexpectedAnswer", "UnexpectedAnswer"],
])("%s is %s for a change and %s for a read", async (code, change, read) => {
  assert.deepEqual(await ended(code), [change, read]);
});

test("google-drive's own refusal comes through as it is", async () => {
  const refusal = new ServiceRefused({
    reason: "File not found",
    service: "Google Drive",
    status: 404,
  });
  const { run } = withConnect(
    serve(implement(make, () => Effect.fail(refusal))),
    { body: {}, status: 200 }
  );
  const result = await run(callDrive(make, { id: "a" }));
  assert.ok(result._tag === "Failure");
  assert.deepEqual(result.failure, refusal);
});
