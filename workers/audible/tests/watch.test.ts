// The check behind the events: the first check of an account records what is there and raises
// nothing; a later one raises one event per change. Connect stands in for Audible, iii's state is
// the test layer's, and the events are served by handlers that record what they were raised with.
import assert from "node:assert/strict";
import { test } from "node:test";

import { withConnect } from "connect/testing";
import { Effect, Layer, Schema } from "effect";
import { call, defineFunction, implement, serve } from "iii-effect";
import { layer as keyValueStore } from "iii-effect-adapters/key-value-store";

import {
  onPreorderArrived,
  onPurchase,
  onWishlistSale,
} from "../src/contracts.ts";
import { service } from "../src/service.ts";
import { settings } from "../src/settings.ts";
import { checkAccount } from "../src/watch.ts";
import type { Sent } from "./fixtures.ts";
import { defaults, product } from "./fixtures.ts";

interface Account {
  library: string[];
  preorders: string[];
  wishlist: Record<string, number>;
}

const audible = (state: Account) => (sent: Sent) => {
  if (sent.path === "/1.0/library") {
    return {
      body: {
        items: state.library.map((asin) =>
          product(asin, { origin_type: "Purchase" })
        ),
      },
      status: 200,
    };
  }
  if (sent.path === "/1.0/orders") {
    return {
      body: {
        orders: state.preorders.map((asin) => ({
          date: "2026-11-01",
          items: [{ asin }],
          state: "ORDER_PENDING_PREORDER",
        })),
      },
      status: 200,
    };
  }
  return {
    body: {
      products: Object.entries(state.wishlist).map(([asin, lowest]) =>
        product(asin, {
          price: {
            credit_price: 1,
            is_credit_price_eligible: true,
            list_price: { base: 30, currency_code: "EUR" },
            lowest_price: { base: lowest, currency_code: "EUR" },
          },
        })
      ),
    },
    status: 200,
  };
};

// The check runs inside an invocation on an engine (the schedule's); here, inside this one.
const Counts = Schema.Struct({
  arrived: Schema.Int,
  purchases: Schema.Int,
  sales: Schema.Int,
});
const runCheck = defineFunction({
  description: "Runs one check of the default account.",
  error: Schema.Unknown,
  id: "test::check",
  input: Schema.Struct({}),
  output: Counts,
});
const runCheckLive = implement(runCheck, () =>
  checkAccount("").pipe(
    Effect.provide(keyValueStore({ scope: "audible.watch" }))
  )
);

const raised: { id: string; asin: string; extra?: unknown }[] = [];
const recording = serve(
  implement(onPurchase, (event) =>
    Effect.sync(() => {
      raised.push({ asin: event.asin, extra: event.kind, id: "purchase" });
      return event;
    })
  ),
  implement(onPreorderArrived, (event) =>
    Effect.sync(() => {
      raised.push({ asin: event.asin, id: "arrived" });
      return event;
    })
  ),
  implement(onWishlistSale, (event) =>
    Effect.sync(() => {
      raised.push({
        asin: event.asin,
        extra: [event.was?.amount ?? null, event.price.amount],
        id: "sale",
      });
      return event;
    })
  )
);

await test("a first check raises nothing; later checks raise purchases, arrivals and sales", async () => {
  const state: Account = {
    library: ["B000000001"],
    preorders: ["B000000002"],
    wishlist: { B000000003: 30, B000000004: 12 },
  };
  const { run } = withConnect(
    Layer.mergeAll(recording, serve(runCheckLive)).pipe(
      Layer.provide(settings.of(defaults))
    ),
    audible(state),
    { account: { site: "api.audible.com" }, service: service.service }
  );
  const check = Effect.gen(function* checks() {
    const first = yield* call(runCheck, {});
    // A pre-order released, a book bought, one wishlist title cheaper, one dearer.
    state.library = ["B000000005", "B000000002", "B000000001"];
    state.preorders = [];
    state.wishlist = { B000000003: 14.99, B000000004: 15 };
    const second = yield* call(runCheck, {});
    // Nothing changed: nothing raised again.
    const third = yield* call(runCheck, {});
    return { first, second, third };
  });

  const result = await run(check);
  assert.ok(
    result._tag === "Success",
    String(result._tag === "Failure" && result.failure)
  );
  assert.deepEqual(result.success.first, {
    arrived: 0,
    purchases: 0,
    sales: 0,
  });
  assert.deepEqual(result.success.second, {
    arrived: 1,
    purchases: 2,
    sales: 1,
  });
  assert.deepEqual(result.success.third, {
    arrived: 0,
    purchases: 0,
    sales: 0,
  });
  assert.deepEqual(raised, [
    { asin: "B000000005", extra: "owned", id: "purchase" },
    { asin: "B000000002", extra: "owned", id: "purchase" },
    { asin: "B000000002", id: "arrived" },
    { asin: "B000000003", extra: [30, 14.99], id: "sale" },
  ]);
});
