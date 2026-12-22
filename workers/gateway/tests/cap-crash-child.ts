// The parent owns the state worker so it can stop this process during a
// compare-and-set, either before the write lands or before its reply arrives.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { testLayer } from "iii-effect";

import { CAP_SCOPE, makeCaps } from "../src/cap-state.ts";
import { settings } from "../src/settings.ts";
import { identity } from "./cap-door-fixture.ts";

const inScope = Schema.is(Schema.Struct({ scope: Schema.Literal(CAP_SCOPE) }));
const worker = testLayer({
  intercept: ({ functionId, payload }, proceed) => {
    if (!inScope(payload)) {
      return proceed;
    }
    return Effect.callback<unknown>((resume) => {
      process.once("message", (result) => {
        const { value } = Schema.decodeUnknownSync(
          Schema.Struct({ value: Schema.Unknown })
        )(result);
        resume(Effect.succeed(value));
      });
      process.send?.({ functionId, payload });
    });
  },
});
const prices = HttpClient.make((req) =>
  Effect.succeed(
    HttpClientResponse.fromWeb(
      req,
      Response.json({
        vendor: { models: { example: { cost: { input: 1, output: 2 } } } },
      })
    )
  )
);
await Effect.runPromise(
  Effect.gen(function* relay() {
    const admit = yield* makeCaps;
    const slot = yield* admit({ ...identity, requests: 2 });
    assert.ok("finish" in slot);
    yield* slot.finish({
      client: "test",
      conversation: "example",
      method: "POST",
      model: "example",
      instance: "main",
      path: "/v1/responses",
      durationMs: 10,
      outcome: "completed",
      status: 200,
      streamed: false,
      websocket: false,
      tokens: { input: 7, output: 2 },
    });
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        worker,
        settings.of(Schema.decodeUnknownSync(settings.schema)({})),
        Layer.succeed(HttpClient.HttpClient)(prices)
      )
    )
  )
);
