// A function that acts on a person's approval looks whether the thing is still what they approved,
// and then writes. A write connect never took is not made again without that look; a read is.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import {
  call,
  CallFailed,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "iii-effect";
import { test } from "vitest";

import { request } from "../src/contracts.ts";
import { defineService, serviceFailures, suites } from "../src/kit.ts";

const mail = defineService(
  suites.google({
    base_url: "https://gmail.googleapis.com",
    id: "gmail",
    name: "Gmail",
    scopes: [],
  })
);

const Asked = Schema.Struct({ method: Schema.String });
const ONE = "/gmail/v1/users/me/drafts/{id}";

const remove = defineFunction({
  description: "Looks at a draft, and deletes it.",
  error: Schema.Union(serviceFailures),
  id: "test-worker::remove",
  input: Schema.Struct({}),
  onBehalf: "sends",
  output: Schema.Struct({}),
});

/** What it asks connect for, while connect never takes the first of these. */
const removing = async (untaken: Readonly<Record<string, number>>) => {
  const steps: string[] = [];
  const left = new Map(Object.entries(untaken));
  const one = { params: { id: "r1" }, path: ONE };
  const functions = serve(
    implement(remove, () =>
      mail
        .send({ ...one, method: "GET" })
        .pipe(
          Effect.andThen(mail.send({ ...one, method: "POST", reads: true })),
          Effect.andThen(mail.send({ ...one, method: "DELETE" })),
          Effect.as({})
        )
    ),
    implement(request, () =>
      Effect.succeed({ account: "work", body: {}, labels: [], status: 200 })
    )
  );
  const world = testLayer({
    intercept: ({ functionId, payload }, proceed) => {
      if (functionId !== request.id) {
        return proceed;
      }
      const { method } = Schema.decodeUnknownSync(Asked)(payload);
      steps.push(method);
      const more = left.get(method) ?? 0;
      left.set(method, more - 1);
      return more > 0
        ? Effect.fail(
            new CallFailed({
              code: "caller_unanswered",
              functionId: request.id,
              message: "the engine did not say who called",
            })
          )
        : proceed;
    },
  });
  const result = await Effect.runPromise(
    Effect.result(call(remove, {})).pipe(
      Effect.provide(functions.pipe(Layer.provideMerge(world)))
    )
  );
  return { result, steps };
};

test("a write connect never took fails, says that nothing was sent, and is not repeated", async () => {
  const { result, steps } = await removing({ DELETE: 1 });
  assert.deepEqual(steps, ["GET", "POST", "DELETE"]);
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "ServiceUnavailable");
  assert.match(result.failure.message, /nothing was sent; try again/u);
});

test("a read connect never took is made again, a POST that only reads too, and the write goes once", async () => {
  const { result, steps } = await removing({ GET: 2, POST: 1 });
  assert.deepEqual(steps, ["GET", "GET", "GET", "POST", "POST", "DELETE"]);
  assert.equal(result._tag, "Success");
});
