// raise: an event goes through the engine whatever the caller passes, and a failure says whether
// it could have reached anyone.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { test } from "vitest";

import {
  CallFailed,
  defineFunction,
  implement,
  neverLanded,
  raise,
  serve,
  testLayer,
} from "../src/index.ts";

const Thing = Schema.Struct({ id: Schema.String });
const onThing = defineFunction({
  description: "Called once per thing.",
  id: "raiser::on-thing",
  input: Thing,
  output: Thing,
  private: true,
});

test("raise goes through the engine, even for a function this worker hosts", async () => {
  const dispatched: (string | undefined)[] = [];
  const worker = serve(implement(onThing, Effect.succeed)).pipe(
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) => {
          dispatched.push(made.dispatch);
          return proceed;
        },
        name: "raiser",
      })
    )
  );
  const answer = await Effect.runPromise(
    raise(onThing, { id: "a" }).pipe(Effect.provide(worker))
  );
  assert.deepEqual(answer, { id: "a" });
  assert.deepEqual(dispatched, ["remote"]);
});

// A failed call with the given code, as the engine answers it.
const failed = (code: string) =>
  new CallFailed({ code, functionId: onThing.id, message: code });

test("neverLanded: the engine's refusals and a caller it did not name; anything else may have landed", () => {
  assert.equal(neverLanded(failed("function_not_found"), onThing), true);
  assert.equal(neverLanded(failed("FORBIDDEN"), onThing), true);
  assert.equal(neverLanded(failed("caller_unanswered"), onThing), true);
  for (const code of [
    "TIMEOUT",
    "interrupted",
    "invocation_failed",
    "UNKNOWN",
  ]) {
    assert.equal(neverLanded(failed(code), onThing), false, code);
  }
  assert.equal(neverLanded({ _tag: "SomethingElse" }, onThing), false);
});

test("neverLanded: a failure the function passes on from further in proves nothing", () => {
  for (const code of ["caller_unanswered", "FORBIDDEN", "function_not_found"]) {
    const inner = { code, functionId: "mail::send", message: code };
    assert.equal(neverLanded(new CallFailed(inner), onThing), false, code);
    const passedOn = { ...inner, functionId: onThing.id, origin: "mail::send" };
    assert.equal(neverLanded(new CallFailed(passedOn), onThing), false, code);
  }
});
