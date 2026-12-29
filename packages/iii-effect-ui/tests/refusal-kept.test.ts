// A function's typed failure reaches the page as itself. The console's client rejects with the
// wire's error object, whose message is iii-effect's envelope: iii's own errorMessage would take
// that JSON apart and keep its sentence alone, so the page could not tell one refusal from another.
import assert from "node:assert/strict";

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { call, ENVELOPE_KEY, FORMAT } from "iii-effect/client";
import { CallFailed, defineFunction } from "iii-effect/contract";
import { test } from "vitest";

import { consoleWorker } from "../src/console.ts";
import { fakeConsole } from "../src/testing.ts";

class Refused extends Schema.TaggedError<Refused>()("Refused", {
  why: Schema.Literals(["address", "key"]),
}) {}

const keep = defineFunction({
  description: "Keeps a key.",
  error: Refused,
  id: "keys::keep",
  input: Schema.Struct({ key: Schema.String }),
  output: Schema.Struct({}),
});

/** What the page sees of a call the console's client rejects with `rejected`. */
const seen = async (rejected: { code: string; message: string }) => {
  const { iii } = fakeConsole(async () => {
    // oxlint-disable-next-line typescript/only-throw-error -- the browser SDK rejects with the wire's object, no Error
    throw await Promise.resolve(rejected);
  });
  return await Effect.runPromise(
    call(keep, { key: "k" }).pipe(
      Effect.flip,
      Effect.provide(consoleWorker(iii))
    )
  );
};

test("a typed failure with a sentence of its own is still the typed failure", async () => {
  const failure = await seen({
    code: "invocation_failed",
    message: JSON.stringify({
      [ENVELOPE_KEY]: FORMAT,
      failure: { _tag: "Refused", why: "address" },
      message: "There is nothing at that address.",
      origin: keep.id,
    }),
  });
  assert.ok(failure instanceof Refused, String(failure));
  assert.equal(failure.why, "address");
});

test("a failure of iii's own is said as iii says it", async () => {
  const failure = await seen({
    code: "function_not_found",
    message: "Function not found",
  });
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.code, "function_not_found");
  assert.match(failure.message, /Function not found/u);
});

const SECRET = "sk-made-up-secret";
const PATH = "/srv/made-up/notes.txt";
const ADDRESS = "ada@example.com";

test("what a failure carries beyond what its contract declares never reaches the page", async () => {
  const more = { at: PATH, key: SECRET, who: ADDRESS };
  const declared = await seen({
    code: "invocation_failed",
    message: JSON.stringify({
      [ENVELOPE_KEY]: FORMAT,
      failure: { _tag: "Refused", why: "key", ...more },
      message: `The key ${SECRET} of ${ADDRESS} in ${PATH} was refused.`,
      origin: keep.id,
    }),
  });
  // One the contract doesn't know, and one whose field holds what it may not.
  const [unknown, broken] = await Promise.all(
    [
      { _tag: "Other", ...more },
      { _tag: "Refused", why: SECRET, ...more },
    ].map(
      async (failure) =>
        await seen({
          code: "invocation_failed",
          message: JSON.stringify({
            [ENVELOPE_KEY]: FORMAT,
            failure,
            message: `${SECRET} ${ADDRESS} ${PATH}`,
            origin: keep.id,
          }),
        })
    )
  );
  assert.ok(declared instanceof Refused);
  assert.ok(unknown instanceof CallFailed && broken instanceof CallFailed);
  assert.equal(unknown.code, "undecodable_failure");
  for (const failure of [declared, unknown, broken]) {
    const shown = `${failure.message} ${String(failure)} ${JSON.stringify(failure)}`;
    for (const withheld of [SECRET, PATH, ADDRESS]) {
      assert.ok(!shown.includes(withheld), shown);
    }
  }
});

test("a crash says what the worker let out of it, and nothing more", async () => {
  const failure = await seen({
    code: "invocation_failed",
    message: "[redacted]",
  });
  assert.ok(failure instanceof CallFailed);
  assert.equal(failure.message, "[redacted]");
});
