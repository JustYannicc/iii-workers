// A worker started with an AUDIBLE_API_URL it cannot take starts all the same and refuses: every
// call to Audible's API answers ServiceUnavailable with one fixed reason before anything is sent,
// and the service is not registered with connect. The setting is read when the worker loads, so
// it is set before the worker's modules are imported; this file runs in a process of its own.
// The worker runs with payloads off (src/index.ts), which the kit requires before it asks for a
// licence: the tests do too.
import "iii-effect/private";
import assert from "node:assert/strict";

import { ServiceUnavailable } from "connect/service";
import { Effect, Layer } from "effect";
import { call, testLayer } from "iii-effect";
import { test } from "vitest";

process.env.AUDIBLE_API_URL = "https://stand-in.example.com/";

const { downloadBook, getBook, listLibrary } =
  await import("../src/contracts.ts");
const { BAD_STAND_IN, service } = await import("../src/service.ts");
const { product, standIn } = await import("./fixtures.ts");

const refusedForTheSetting = (result: {
  readonly _tag: string;
  readonly failure?: unknown;
}) =>
  result._tag === "Failure" &&
  result.failure instanceof ServiceUnavailable &&
  result.failure.reason === BAD_STAND_IN;

test("with an AUDIBLE_API_URL off this machine, every call refuses with the fixed reason and sends nothing", async () => {
  const { run, sent } = standIn({
    body: { item: product("B0EXAMPLE1"), items: [] },
    status: 200,
  });
  const results = [
    await run(call(listLibrary, {})),
    await run(call(getBook, { asin: "B0EXAMPLE1" })),
    await run(call(downloadBook, { asin: "B0EXAMPLE1", wait_seconds: 0 })),
  ];
  for (const result of results) {
    assert.ok(refusedForTheSetting(result), JSON.stringify(result));
  }
  assert.equal(sent.length, 0, "no request went anywhere");
  assert.doesNotMatch(
    BAD_STAND_IN,
    /stand-in\.example/u,
    "the reason is fixed, never the value it was given"
  );
});

test("with an AUDIBLE_API_URL off this machine, the service is not registered with connect", async () => {
  const made: string[] = [];
  await Effect.runPromise(
    // Built, then the scope yields so what the layer forks (the kit's registration) runs.
    Layer.build(service.registered).pipe(
      Effect.andThen(Effect.yieldNow),
      Effect.scoped,
      Effect.provide(
        testLayer({
          intercept: (call_, proceed) => {
            made.push(call_.functionId);
            return proceed;
          },
        })
      )
    )
  );
  assert.deepEqual(made, []);
});
