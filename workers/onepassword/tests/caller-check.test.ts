// The caller check over a stand-in secrets worker: what it reports for each answer, and that it
// never asks to share a name something is stored under.
import assert from "node:assert/strict";

import { Effect, Layer } from "effect";
import { call, CallFailed, serve, testLayer } from "iii-effect";
import { test } from "vitest";

import manifest from "../package.json" with { type: "json" };
import { callerCheckLive } from "../src/caller-check.ts";
import { callerCheck, PROBE_NAME } from "../src/contracts.ts";

/** How the stand-in secrets worker answers `get` and `access`, and what it was asked. */
interface Secrets {
  readonly stored: boolean;
  readonly access: "refuse" | "missing" | "accept";
  readonly asked: string[];
}

/** secrets::access failing with `code`, as the engine reports it. */
const failure = (code: string) =>
  Effect.fail(
    new CallFailed({ code, functionId: "secrets::access", message: code })
  );

const run = async (secrets: Secrets) => {
  const worker = serve(callerCheckLive).pipe(
    Layer.provideMerge(
      testLayer({
        intercept: ({ functionId, payload }, proceed) => {
          if (functionId === "secrets::get") {
            secrets.asked.push(`get ${JSON.stringify(payload)}`);
            return Effect.succeed(secrets.stored ? { name: PROBE_NAME } : null);
          }
          if (functionId === "secrets::access") {
            secrets.asked.push(`access ${JSON.stringify(payload)}`);
            if (secrets.access === "refuse") {
              return failure("SECRET_FORBIDDEN");
            }
            if (secrets.access === "missing") {
              return failure("SECRET_NOT_FOUND");
            }
            return Effect.succeed({ consumers: ["onepassword"] });
          }
          return proceed;
        },
        name: manifest.name,
      })
    )
  );
  return await Effect.runPromise(
    call(callerCheck, {}).pipe(Effect.provide(worker))
  );
};

test("a secrets worker that checks callers refuses, and the check says so", async () => {
  const asked: string[] = [];
  const answer = await run({ access: "refuse", asked, stored: false });
  assert.deepEqual(answer, { code: "SECRET_FORBIDDEN", refused: true });
  assert.equal(asked.length, 2);
  assert.match(asked[1] ?? "", new RegExp(PROBE_NAME, "u"));
});

test("a secrets worker without this check is reported as not refusing", async () => {
  const asked: string[] = [];
  assert.deepEqual(await run({ access: "missing", asked, stored: false }), {
    code: "SECRET_NOT_FOUND",
    refused: false,
  });
  assert.deepEqual(await run({ access: "accept", asked: [], stored: false }), {
    code: "ACCEPTED",
    refused: false,
  });
});

test("nothing is tried while something is stored under the reserved name", async () => {
  const asked: string[] = [];
  assert.deepEqual(await run({ access: "accept", asked, stored: true }), {
    code: "PROBE_NAME_TAKEN",
    refused: false,
  });
  assert.equal(
    asked.some((line) => line.startsWith("access")),
    false
  );
});
