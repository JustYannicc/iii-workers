import assert from "node:assert/strict";
import { test } from "node:test";

import { Effect, Layer, Schema } from "effect";
import type { WideEvent } from "evlog";
import { call, defineFunction, implement, serve, testLayer } from "iii-effect";

import { NeedsPersonApproval, REFUSALS, refusing } from "../src/index.ts";

class NotOffered extends Schema.TaggedError<NotOffered>()("NotOffered", {
  route: Schema.String,
}) {}

const Order = Schema.Struct({ item: Schema.String });

const order = defineFunction({
  description: "Orders an item. Not offered yet.",
  error: Schema.Union([NotOffered, NeedsPersonApproval]),
  id: "shop::order::place",
  input: Order,
  onBehalf: "spends",
  output: Schema.Struct({ placed: Schema.Boolean }),
  refuses: "The shop's checkout is not built yet",
});

await test("a refusing handler answers its refusal and says why on the wide event", async () => {
  const events: WideEvent[] = [];
  const worker = serve(
    implement(
      order,
      refusing(
        order,
        ({ item }) => new NotOffered({ route: `checkout ${item}` })
      )
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(order, { item: "milk" })).pipe(Effect.provide(worker))
  );
  assert.ok(result._tag === "Failure");
  assert.ok(result.failure instanceof NotOffered);
  assert.equal(result.failure.route, "checkout milk");
  assert.equal(events[0]?.refused, "The shop's checkout is not built yet");
});

await test("a note puts the worker's own fields on the wide event, beside why", async () => {
  const events: WideEvent[] = [];
  const worker = serve(
    implement(
      order,
      refusing(
        order,
        () => new NotOffered({ route: "checkout" }),
        ({ item }) => Effect.succeed({ shop: { item, refused: "ordering" } })
      )
    )
  ).pipe(
    Layer.provideMerge(
      testLayer({
        onEvent: (event) => {
          events.push(event);
        },
      })
    )
  );
  const result = await Effect.runPromise(
    Effect.result(call(order, { item: "milk" })).pipe(Effect.provide(worker))
  );
  assert.ok(result._tag === "Failure" && result.failure instanceof NotOffered);
  assert.deepEqual(events[0]?.shop, { item: "milk", refused: "ordering" });
  assert.equal(events[0]?.refused, "The shop's checkout is not built yet");
});

await test("refusing is only for a contract that says why it refuses", () => {
  const { refuses: _why, ...rest } = order;
  assert.throws(
    () => refusing(rest, () => new NotOffered({ route: "x" })),
    /shop::order::place: refusing is for a contract that says why it refuses/u
  );
});

await test("refusing answers a refusal, never NeedsPersonApproval", () => {
  // The type refuses it: NeedsPersonApproval is one of the contract's failures, but no refusal.
  const approval = new NeedsPersonApproval({
    message: "no",
    reason: "not_allowed",
  });
  // @ts-expect-error NeedsPersonApproval is not NotOffered, NotPossible or NeedsAnotherRoute.
  // @effect-diagnostics-next-line missingEffectError:off -- the refused failure is the test; @ts-expect-error does not cover Effect's diagnostics (Effect-TS/tsgo#1101)
  refusing(order, () => approval);
  assert.deepEqual(REFUSALS, [
    "NotOffered",
    "NotPossible",
    "NeedsAnotherRoute",
  ]);
});

await test("a failure whose tag is no refusal at run time is a defect, not an answer", async () => {
  const worker = serve(
    implement(
      order,
      refusing(order, () => {
        const changed = new NotOffered({ route: "x" });
        Object.defineProperty(changed, "_tag", {
          value: "NeedsPersonApproval",
        });
        return changed;
      })
    )
  ).pipe(Layer.provideMerge(testLayer({})));
  const result = await Effect.runPromise(
    Effect.exit(call(order, { item: "milk" })).pipe(Effect.provide(worker))
  );
  assert.ok(result._tag === "Failure");
  assert.match(
    String(result.cause),
    /refusing answers NotOffered, NotPossible or NeedsAnotherRoute, not NeedsPersonApproval/u
  );
});
