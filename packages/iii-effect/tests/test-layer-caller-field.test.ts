// What reaches a function as its payload on `testLayer`: with the engine's own field where the engine
// puts it, without it where it does not. The same calls gave the same on an engine of iii 0.28.0.
import assert from "node:assert/strict";

import { Effect, Layer, Schema } from "effect";
import { test } from "vitest";

import {
  call,
  callerConnection,
  CurrentInvocation,
  defineFunction,
  implement,
  raise,
  serve,
  testLayer,
} from "../src/index.ts";
import type { CallOptions, IIIWorker, TestLayerOptions } from "../src/index.ts";

const FIELD = "_caller_worker_id";
const Id = Schema.Struct({
  [FIELD]: Schema.String.check(
    Schema.isPattern(
      /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-8[\da-f]{3}-[\da-f]{12}$/u
    )
  ),
});
const idOf = (payload: Schema.Json) =>
  Schema.decodeUnknownSync(Id)(payload)[FIELD];

const see = (id: string) =>
  defineFunction({
    description: "Answers the payload it got.",
    id,
    input: Schema.Json,
    output: Schema.Json,
  });
const mine = see("shop::see");
const theirs = see("post::see");
const answers = (spec: typeof mine) =>
  implement(spec, () =>
    CurrentInvocation.pipe(
      Effect.flatMap((invocation) =>
        Schema.decodeUnknownEffect(Schema.Json)(invocation?.payload)
      ),
      Effect.orDie
    )
  );
const through = defineFunction({
  description: "Calls each from inside the shop.",
  id: "shop::through",
  input: Schema.Struct({}),
  output: Schema.Struct({
    mine: Schema.Json,
    raised: Schema.Json,
    theirs: Schema.Json,
  }),
});
const served = serve(
  answers(mine),
  answers(theirs),
  implement(through, () =>
    Effect.all({
      mine: call(mine, { a: 1 }),
      raised: raise(mine, { a: 1 }),
      theirs: call(theirs, { a: 1 }),
    }).pipe(Effect.orDie)
  )
);
const on = async <A, E>(
  effect: Effect.Effect<A, E, IIIWorker>,
  options: TestLayerOptions = {}
) =>
  await Effect.runPromise(
    effect.pipe(
      Effect.provide(
        served.pipe(Layer.provideMerge(testLayer({ name: "shop", ...options })))
      )
    )
  );
const got = async (payload: Schema.Json, options?: CallOptions) =>
  await on(call(mine, payload, options));

test("an object gets the caller's connection id, over one the caller sent", async () => {
  const payload = await got({ a: 1 });
  assert.deepEqual(payload, { [FIELD]: idOf(payload), a: 1 });
  assert.deepEqual(await got({ [FIELD]: "forged", a: 1 }), payload);
  assert.deepEqual(await got({}), { [FIELD]: idOf(payload) });
});

test.each([[null], [[1, 2]], ["text"], [3]])(
  "a payload that is no object stays as it is: %j",
  async (payload) => {
    assert.deepEqual(await got(payload), payload);
  }
);

const by = async (worker: string) =>
  idOf(await on(call(mine, {}), { caller: { worker } }));

test("each caller has an id of its own, the same at every call", async () => {
  const [console_, harness, again] = await Promise.all(
    ["browser:1", "harness", "harness"].map(by)
  );
  assert.equal(harness, again);
  assert.notEqual(harness, console_);
});

test("a test names the connection a call comes from", async () => {
  assert.deepEqual(
    await got({ a: 1 }, { metadata: { __test_connection: "c-1" } }),
    { [FIELD]: "c-1", a: 1 }
  );
});

test("a worker's own function, called from inside it, gets what was sent", async () => {
  const inside = await on(call(through, {}));
  assert.deepEqual(inside.mine, { a: 1 });
  // Another worker's goes through the engine, and so does an event the worker raises.
  assert.deepEqual(inside.theirs, { [FIELD]: idOf(inside.theirs), a: 1 });
  assert.deepEqual(inside.raised, inside.theirs);
});

test("an activation comes from the engine, without a caller's id", async () => {
  const metadata = { __test_observer: "o-1" };
  assert.deepEqual(await got({ a: 1 }, { metadata }), { a: 1 });
  assert.deepEqual(await got({ [FIELD]: "sent", a: 1 }, { metadata }), {
    a: 1,
  });
});

test("the handler is told the connection the payload carries, and none for an activation", async () => {
  const asks = defineFunction({
    description: "Answers the connection it was called from.",
    id: "shop::asks",
    input: Schema.Struct({}),
    output: Schema.NullOr(Schema.String),
  });
  const told = async (options?: CallOptions) =>
    await Effect.runPromise(
      call(asks, {}, options).pipe(
        Effect.provide(
          serve(
            implement(asks, () =>
              callerConnection.pipe(Effect.map((id) => id ?? null))
            )
          ).pipe(Layer.provideMerge(testLayer({ name: "shop" })))
        )
      )
    );
  assert.equal(await told({ metadata: { __test_connection: "c-1" } }), "c-1");
  assert.equal(await told(), idOf(await got({})));
  assert.equal(await told({ metadata: { __test_observer: "o-1" } }), null);
});
