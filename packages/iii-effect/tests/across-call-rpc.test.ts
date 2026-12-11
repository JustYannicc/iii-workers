/* oxlint-disable max-classes-per-file -- a middleware and the service it provides, one line each. */
// effect/rpc beside iii: `RpcTest.makeClient` and an `RpcMiddleware` run in one process with no
// engine; `RequestResolver` batching over `call` sends one call per batch only to a function
// that takes many at once.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  Context,
  Effect,
  Exit,
  Layer,
  Request,
  RequestResolver,
  Schema,
} from "effect";
import { Rpc, RpcGroup, RpcMiddleware, RpcTest } from "effect/rpc";

import {
  call,
  defineFunction,
  implement,
  serve,
  testLayer,
} from "../src/index.ts";
import type { IIIWorker } from "../src/index.ts";

class Caller extends Context.Service<Caller, { readonly name: string }>()(
  "test/Caller"
) {}
/** Server middleware: reads a header, provides who called. */
class Identify extends RpcMiddleware.Service<Identify, { provides: Caller }>()(
  "test/Identify"
) {}

const Greet = Rpc.make("Greet", {
  payload: { greeting: Schema.String },
  success: Schema.String,
});
const Greetings = RpcGroup.make(Greet).middleware(Identify);

await test("RpcTest.makeClient runs a group and its middleware in one process, headers included", async () => {
  const handlers = Greetings.toLayer({
    Greet: ({ greeting }) =>
      Effect.map(Effect.service(Caller), ({ name }) => `${greeting}, ${name}`),
  });
  const identify = Layer.succeed(Identify, (effect, { headers }) =>
    Effect.provideService(effect, Caller, {
      name: headers["x-name"] ?? "nobody",
    })
  );
  const answer = await Effect.runPromise(
    Effect.gen(function* greetInProcess() {
      const client = yield* RpcTest.makeClient(Greetings);
      return yield* client.Greet(
        { greeting: "Hello" },
        { headers: { "x-name": "Ada" } }
      );
    }).pipe(Effect.scoped, Effect.provide([handlers, identify]))
  );
  assert.equal(answer, "Hello, Ada");
});

// `RequestResolver` over `call`: requests made together are sent as one call of a function that
// takes a list; the engine has no batch call of its own.
const prices = defineFunction({
  description: "Prices of many SKUs in one call.",
  id: "test::prices",
  input: Schema.Struct({ skus: Schema.Array(Schema.String) }),
  output: Schema.Struct({ cents: Schema.Array(Schema.Int) }),
});

interface PriceRequest extends Request.Request<number> {
  readonly _tag: "Price";
  readonly sku: string;
}
const price = Request.tagged<PriceRequest>("Price");

await test("RequestResolver.make over a call: ten requests made together are one call of a many-form function", async () => {
  const received: (readonly string[])[] = [];
  const pricesLive = implement(prices, ({ skus }) =>
    Effect.sync(() => {
      received.push(skus);
      return { cents: skus.map((sku) => sku.length * 100) };
    })
  );
  const skus = Array.from({ length: 10 }, (_, index) => "x".repeat(index + 1));
  const answers = await Effect.runPromise(
    Effect.gen(function* priceAll() {
      // A resolver runs with no requirements: it takes the worker from where it is made.
      const worker = yield* Effect.context<IIIWorker>();
      const resolver = RequestResolver.make<PriceRequest>((entries) =>
        call(prices, { skus: entries.map(({ request }) => request.sku) }).pipe(
          Effect.flatMap(({ cents }) =>
            Effect.sync(() => {
              for (const [index, entry] of entries.entries()) {
                entry.completeUnsafe(Exit.succeed(cents[index] ?? 0));
              }
            })
          ),
          Effect.orDie,
          Effect.provideContext(worker)
        )
      );
      return yield* Effect.forEach(
        skus,
        (sku) => Effect.request(price({ sku }), resolver),
        { concurrency: "unbounded" }
      );
    }).pipe(
      Effect.provide(serve(pricesLive).pipe(Layer.provideMerge(testLayer())))
    )
  );
  assert.equal(received.length, 1);
  assert.deepEqual(received[0], skus);
  assert.deepEqual(
    answers,
    skus.map((sku) => sku.length * 100)
  );
});
