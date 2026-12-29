// What a backend's action that ended in the engine says: whether something may have happened.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { CallFailed, testLayer } from "iii-effect";
import { test } from "vitest";

import { askToAct } from "../src/router.ts";
import { settings } from "../src/settings.ts";

const reasonWhen = async (code: string) => {
  const failure = await Effect.runPromise(
    Effect.flip(askToAct("fake", { action: "lock.unlock" })).pipe(
      Effect.provide(
        Layer.merge(
          settings.of(Schema.decodeUnknownSync(settings.schema)({})),
          testLayer({
            intercept: ({ functionId }) =>
              Effect.fail(
                new CallFailed({ code, functionId, message: "no answer" })
              ),
          })
        )
      )
    )
  );
  assert.equal(failure._tag, "Unavailable");
  return failure._tag === "Unavailable" ? failure.reason : "";
};

test("an action the backend surely never started is not said to have maybe happened", async () => {
  const never = ["caller_unanswered", "denied", "function_not_found", "held"];
  for (const reason of await Promise.all(never.map(reasonWhen))) {
    assert.equal(reason, "fake: no answer");
  }
});

test("any other end of an action says that it may have happened", async () => {
  const unsure = ["TIMEOUT", "interrupted", "invocation_failed"];
  for (const reason of await Promise.all(unsure.map(reasonWhen))) {
    assert.match(reason, /it may have happened, so look before trying again$/u);
  }
});
