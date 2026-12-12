// greeter::compose against a stand-in model router: the request it sends, the greeting it returns,
// and its failures. No real model is called.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { CallFailed, call, serve, testLayer } from "iii-effect";
import type { IIIWorker } from "iii-effect";

import manifest from "../package.json" with { type: "json" };
import { composeLive } from "../src/compose.ts";
import { compose } from "../src/contracts.ts";
import { settings } from "../src/settings.ts";

/** What the stand-in router keeps of each request: the model it was asked for. */
const Sent = Schema.Struct({ model: Schema.String });
type SentRequest = typeof Sent.Type;
const asSent = Schema.decodeUnknownSync(Sent);

const answer = (text: string) => ({
  message: {
    content: [{ text, type: "text" }],
    model: "m",
    provider: "p",
    stop_reason: "end",
    timestamp: 0,
  },
  model: "m",
  provider: "p",
});

const run = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  model: string,
  sent: SentRequest[] = [],
  reply: Effect.Effect<unknown, CallFailed> = Effect.succeed(
    answer(" Good morning, Ada! ")
  )
) => {
  const events: WideEvent[] = [];
  const worker = serve(composeLive).pipe(
    Layer.provide(settings.of({ greeting: "Hello", model })),
    Layer.provideMerge(
      testLayer({
        intercept: (made, proceed) => {
          switch (made.functionId) {
            case "router::route": {
              return Effect.succeed({ provider: "p" });
            }
            case "router::models::get": {
              return Effect.succeed(null);
            }
            case "engine::functions::info": {
              return Effect.succeed({ functions: [] });
            }
            case "router::complete": {
              sent.push(asSent(made.payload));
              return reply;
            }
            default: {
              return proceed;
            }
          }
        },
        name: manifest.name,
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(effect).pipe(Effect.provide(worker))
  );
  return { events, result };
};

await test("asks the model in the setting through the router, and returns its greeting", async () => {
  const sent: SentRequest[] = [];
  const { events, result } = await run(
    call(compose, { name: "Ada" }),
    "m",
    sent
  );
  assert.ok(result._tag === "Success");
  assert.deepEqual(result.success, { message: "Good morning, Ada!" });
  assert.equal(sent[0]?.model, "m");
  const event = events.find((entry) => entry.compose !== undefined);
  assert.partialDeepStrictEqual(event?.compose, { model: "m", name: "Ada" });
});

await test("fails with NoModel while the setting is empty, and asks no model", async () => {
  const sent: SentRequest[] = [];
  const { result } = await run(call(compose, { name: "Ada" }), "", sent);
  assert.ok(result._tag === "Failure");
  assert.equal(result.failure._tag, "NoModel");
  assert.equal(sent.length, 0);
});

await test("fails with ModelFailed, naming the router's reason, when the model does not answer", async () => {
  const { result } = await run(
    call(compose, { name: "Ada" }),
    "m",
    [],
    Effect.fail(
      new CallFailed({
        code: "router/no_provider_for_model",
        functionId: "router::complete",
        message: "No configured provider can serve model",
      })
    )
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure._tag === "ModelFailed");
  assert.equal(result.failure.reason, "InvalidRequestError");
});
